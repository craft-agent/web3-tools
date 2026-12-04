import { ToolError } from "../errors"
import { isoTimeMs } from "../time"
import { encodeCursor, type HistoryCursor } from "./cursor"
import { MINUTE_MS, windowOf, type Bounds, type Timed, type Window } from "./read.window"
import { HISTORY_CAP_FLOOR } from "./venue.history"
import type { Venue } from "./venue"

/** Whether a forward page has a newer page after it: `more` (`next_cursor` continues) or `end` (the window is read to its end). */
export const NEWER = ["more", "end"] as const

/** What a cursor of a forward read belongs to besides its window and its place: the method, network, address and filters. */
export type HistoryBelongs = Omit<HistoryCursor, "start" | "end" | "from" | "skip">

/** What one forward page is read from. */
type ForwardRead<R extends Timed> = {
  venue: Venue
  /** What the answer is called in the message of one that does not fit (`list of fills`). */
  what: string
  window: Window
  cursor: HistoryCursor | null
  limit: number
  belongs: HistoryBelongs
  /** The one data request of the page: the rows from `bounds.from` to `bounds.to`, both inclusive, oldest first. */
  fetch: (bounds: Bounds) => Promise<readonly R[]>
  /** Keeps a row for the page; left out, every row. A row it drops is still scanned. */
  keep?: (row: R) => boolean
}

/**
 * A forward page: its rows oldest first, how many rows of the answer were scanned, the cursor of the next page and the
 * time of the answer's first row before any `keep` (null for an empty answer), which says where the venue's rows begin.
 */
export type ForwardPage<R extends Timed> = {
  rows: R[]
  scanned: number
  nextCursor: string | null
  earliest: number | null
}

/** `ms` as ISO 8601 UTC with its milliseconds, since rows of history share seconds and order matters within one. */
export function isoExact(ms: number): string {
  return isoTimeMs(ms, { keepMilliseconds: true })
}

/**
 * The window of a read of history: the cursor's, else `end` (now by default) and `start` (`lookback` before the end by
 * default). A start after the end, an end in the future and an `end` beside a cursor are `invalid_argument`.
 */
export function historyWindow(
  args: { start?: string; end?: string },
  cursor: HistoryCursor | null,
  lookback: number,
  now: number,
): Window {
  return windowOf(args, cursor, { step: MINUTE_MS, lookback }, now)
}

/** Refuses, as an unexpected answer, rows that are not in ascending time (rows may share a millisecond) or lie outside `bounds`. */
function assertAscending(venue: Venue, what: string, rows: readonly Timed[], bounds: Bounds): void {
  const fits = rows.every(
    (row, index) =>
      row.time >= bounds.from && row.time <= bounds.to && (index === 0 || row.time >= rows[index - 1]!.time),
  )
  if (!fits) throw venue.unexpected(what)
}

/**
 * One page of history read forward: the first `limit` rows (after `keep`) at or after the cursor's place, oldest first,
 * from one data request that asks from the cursor's time, inclusive, to the window's end. A page may end inside a
 * millisecond: the cursor holds the time of the last row scanned and how many rows at exactly that time the answer has
 * given (`skip`), and the next request, which starts at that time, drops that many rows first. An answer with fewer
 * rows at the cursor's time than `skip` means the venue's history changed under the read: `upstream_error`.
 *
 * The read ends (`nextCursor` null) only when the answer held fewer rows than the smallest cap the venue documents
 * ({@link HISTORY_CAP_FLOOR}) and the page was not cut by `limit`: such an answer cannot have been cut by a cap. An
 * answer that may have been is followed on, which costs at most one more request at the end of a window.
 */
export async function readForward<R extends Timed>(read: ForwardRead<R>): Promise<ForwardPage<R>> {
  const { venue, what, window, cursor, limit } = read
  const from = cursor?.from ?? window.start
  const skip = cursor?.skip ?? 0
  const answer = await read.fetch({ from, to: window.end })
  assertAscending(venue, what, answer, { from, to: window.end })
  if (answer.filter((row) => row.time === from).length < skip) throw venue.unexpected(what)

  const fresh = answer.slice(skip)
  const rows: R[] = []
  let scanned = fresh.length
  for (const [index, row] of fresh.entries()) {
    if (read.keep && !read.keep(row)) continue
    if (rows.length === limit) {
      scanned = index
      break
    }
    rows.push(row)
  }

  const earliest = answer[0]?.time ?? null
  const cut = scanned < fresh.length
  if (!cut && answer.length < HISTORY_CAP_FLOOR) return { rows, scanned, nextCursor: null, earliest }
  const reached = skip + scanned
  const last = answer[reached - 1]!
  const firstAtLast = answer.findIndex((row) => row.time === last.time)
  if (last.time === from && reached - firstAtLast === skip) {
    throw new ToolError(
      "upstream_error",
      `${venue.network.name} holds more rows at ${isoExact(from)} than it answers in one request, so the read cannot continue past that time.`,
    )
  }
  const nextCursor = encodeCursor({
    ...read.belongs,
    start: window.start,
    end: window.end,
    from: last.time,
    skip: reached - firstAtLast,
  })
  return { rows, scanned, nextCursor, earliest }
}

/** The times of the first and the last of `rows`, with their milliseconds; null for none. */
export function pageOf(rows: readonly Timed[]): { from: string; to: string } | null {
  const first = rows[0]
  const last = rows[rows.length - 1]
  return first && last ? { from: isoExact(first.time), to: isoExact(last.time) } : null
}

/**
 * The fields every forward result has beside its rows: the window this call covers, what the page holds (null when
 * empty), the cursor of the next page and whether there is one.
 */
export function historyFields(window: Window, rows: readonly Timed[], nextCursor: string | null) {
  return {
    window: { start: isoExact(window.start), end: isoExact(window.end) },
    page: pageOf(rows),
    next_cursor: nextCursor,
    newer: nextCursor === null ? ("end" as const) : ("more" as const),
  }
}
