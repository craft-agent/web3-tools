import { ToolError } from "../errors"
import { isoTimeMs, parseTime } from "../time"
import { cursorMismatch, encodeCursor, type PageCursor } from "./cursor"
import { FUNDING_ROWS_CAP } from "./venue.funding"

/** A minute, an hour and a day in milliseconds. */
export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

/** How many rows a page holds when the call gives no `limit`. */
export const PAGE_DEFAULT_LIMIT = 100

/** The most rows a page may hold: the venue answers at most 500 funding rows a request. */
export const PAGE_MAX_LIMIT = FUNDING_ROWS_CAP

/**
 * Why a page has an older page after it or not: `more` (`next_cursor` continues), `start` (the page has rows and
 * reaches the window's start), `none` (the page is empty and so is everything older in the window: the venue has no
 * row there) and `cut` (the same, but the window starts before the time the venue keeps candles from, so what it
 * asked for may be gone; `not_read` says so).
 */
export const OLDER = ["more", "start", "none", "cut"] as const

/** One of the {@link OLDER} reasons. */
export type Older = (typeof OLDER)[number]

/** What a call covers in milliseconds, both bounds inclusive: the window's start, and the end of this page. */
export type Window = { start: number; end: number }

/** The bounds of the one request a page makes, both inclusive. */
export type Bounds = { from: number; to: number }

/** A row of a paged read: it has the time the page is cut by. */
export type Timed = { readonly time: number }

/** A page's rows, oldest first, where the next page ends, and why it does or does not go on. */
export type Settled<R extends Timed> = { rows: R[]; nextEnd: number | null; older: Older }

/** How a method pages: the length of a row's step and the span of time a page looks back over, in milliseconds. */
export type Pacing = { step: number; lookback: number }

/**
 * The window a call covers. With a `cursor` it is the cursor's window, whose start `start` may only repeat and whose
 * end is held by the cursor, so `end` is refused. Otherwise `end` is now unless given (and at most one `step` ahead of
 * now), and `start` is one page (`lookback`) before the end unless given; a start after the end is
 * `invalid_argument`. Nothing is requested.
 */
export function windowOf(
  args: { start?: string; end?: string },
  cursor: Pick<PageCursor, "start" | "end"> | null,
  pacing: Pacing,
  now: number,
): Window {
  if (cursor) {
    if (args.end !== undefined) {
      throw new ToolError("invalid_argument", "With `cursor`, `end` is held by the cursor; leave `end` out.")
    }
    if (args.start !== undefined && parseTime(args.start, "start") !== cursor.start) throw cursorMismatch("window")
    return { start: cursor.start, end: cursor.end }
  }
  const end = args.end === undefined ? now : parseTime(args.end, "end")
  if (end > now + pacing.step) {
    throw new ToolError("invalid_argument", "`end` is in the future; leave it out to read up to now.")
  }
  const start = args.start === undefined ? end - pacing.lookback : parseTime(args.start, "start")
  if (start > end)
    throw new ToolError("invalid_argument", "`start` is after `end`; a window reads from `start` up to `end`.")
  return { start, end }
}

/** The request of the page that ends at `end` (not before the window's `start`): back `lookback`, but not before `start`. */
export function pageBounds(start: number, end: number, lookback: number): Bounds {
  return { from: Math.max(start, end - lookback), to: end }
}

/**
 * The rows of `fetched` whose time is inside `bounds`. A row the venue gives outside them (a candle that was open at
 * `from` but opened before it) belongs to the page that covers its own time, so it is left to that page.
 */
export function within<R extends Timed>(fetched: readonly R[], bounds: Bounds): R[] {
  return fetched.filter((row) => row.time >= bounds.from && row.time <= bounds.to)
}

/**
 * The page of `inside`, the rows found inside `bounds` (oldest first), and what comes after it. The page is the
 * newest `limit` of them. A page with more rows than that continues just before its oldest row, so no row is lost; a
 * page that does not reach the window's `start` continues just before its own lower bound; one that does ends the read
 * (`start`). An empty page ends the read too, as `cut` where `unread` says that the window starts before what the venue
 * keeps, else as `none`: a read that wants to look past an empty page asks again before settling.
 */
export function settlePage<R extends Timed>(
  inside: readonly R[],
  bounds: Bounds,
  start: number,
  unread: boolean,
  limit: number,
): Settled<R> {
  if (inside.length === 0) return { rows: [], nextEnd: null, older: unread ? "cut" : "none" }
  const rows = inside.slice(-limit)
  if (rows.length < inside.length) return { rows, nextEnd: rows[0]!.time - 1, older: "more" }
  if (bounds.from > start) return { rows, nextEnd: bounds.from - 1, older: "more" }
  return { rows, nextEnd: null, older: "start" }
}

/**
 * The fields every paged result has beside its rows: the window this call covers, what the page holds (null when
 * empty), the cursor of the next page (null when there is none) and why. `scope` is what the cursor belongs to.
 */
export function pagedFields<R extends Timed>(
  window: Window,
  settled: Settled<R>,
  scope: Omit<PageCursor, "start" | "end">,
) {
  const { rows, nextEnd, older } = settled
  return {
    window: { start: isoTimeMs(window.start), end: isoTimeMs(window.end) },
    page: rows.length > 0 ? { from: isoTimeMs(rows[0]!.time), to: isoTimeMs(rows[rows.length - 1]!.time) } : null,
    next_cursor: nextEnd === null ? null : encodeCursor({ ...scope, start: window.start, end: nextEnd }),
    older,
  }
}
