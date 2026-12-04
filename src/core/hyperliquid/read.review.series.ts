import { decodeHistoryCursor, type HistoryCursor } from "./cursor"
import { readForward, type HistoryBelongs } from "./read.history"
import type { Bounds, Timed, Window } from "./read.window"
import type { Venue } from "./venue"

/** Shared by the series of one review: once one fails, the others make no further request. */
export type Halt = { stopped: boolean }

/** What one series of a review is read from. */
type SeriesRead<R extends Timed> = {
  venue: Venue
  /** What the answer is called in the message of one that does not fit (`list of fills`). */
  what: string
  window: Window
  /** The most data requests the series makes. */
  requests: number
  /** The most rows one request contributes. */
  perRequest: number
  belongs: HistoryBelongs
  /** The one data request of a page: the rows from `bounds.from` to `bounds.to`, both inclusive, oldest first. */
  fetch: (bounds: Bounds) => Promise<readonly R[]>
  /** Keeps a row; left out, every row. */
  keep?: (row: R) => boolean
  halt: Halt
}

/** The rows a series read, oldest first, whether it saw the window's end, and if not, the time its last request reached. */
export type Series<R extends Timed> = { rows: R[]; complete: boolean; reachedTo: number | null }

/**
 * A window read forward in at most `requests` data requests, each a page of {@link readForward} of `perRequest` rows
 * that goes on from where the last one stopped. It is complete only when a request's answer was too short to have been
 * cut by a cap (the page has no cursor); otherwise `reachedTo` is the time of the last row scanned, and everything
 * after it in the window was not read.
 */
export async function readSeries<R extends Timed>(read: SeriesRead<R>): Promise<Series<R>> {
  const { venue, what, window, belongs, fetch, keep } = read
  const rows: R[] = []
  let cursor: HistoryCursor | null = null
  for (let request = 0; request < read.requests && !read.halt.stopped; request++) {
    const page = await readForward<R>({ venue, what, window, cursor, limit: read.perRequest, belongs, fetch, keep })
    rows.push(...page.rows)
    if (page.nextCursor === null) return { rows, complete: true, reachedTo: null }
    cursor = decodeHistoryCursor(page.nextCursor, belongs)
  }
  return { rows, complete: false, reachedTo: cursor?.from ?? window.start }
}
