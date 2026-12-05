import { isoTimeMs } from "../time"
import { assertCursorCoin, decodeCursor } from "./cursor"
import { compareDecimals, formatDecimal, formatExact, percentChange, sum, type Decimal } from "./decimal"
import { ANSWER } from "./listing.shared"
import { CANDLE_COLUMNS, type CandlesResult } from "./read.candles.schema"
import { INTERVAL_MS, oldestKept, unreadNote, type Interval } from "./read.candles.window"
import { marketHeader } from "./read.header"
import { PAGE_DEFAULT_LIMIT, pageBounds, pagedFields, settlePage, windowOf, within, type Bounds } from "./read.window"
import { resolveMarket } from "./resolve"
import { candlesAnswer, type CandleAnswer } from "./venue.candles"
import { decimalOf } from "./venue.decimal"
import type { Venue } from "./venue"

/** The figure a change in percent is shown to. */
const CHANGE_DECIMALS = 2

/** The arguments `candles` takes besides the network, as the tool checked their shapes. */
export type CandlesParams = {
  coin: string
  dex?: string
  interval: Interval
  start?: string
  end?: string
  limit?: number
  cursor?: string
}

/** A candle with the time a page is cut by: when it opened. */
type Row = { time: number; candle: CandleAnswer }

/** Refuses, as an unexpected answer, candles of another coin or interval, that close before they open or that are not ascending. */
function assertCandles(venue: Venue, candles: readonly CandleAnswer[], coin: string, interval: Interval): void {
  const fits = candles.every(
    (candle, index) =>
      candle.s === coin &&
      candle.i === interval &&
      candle.t < candle.T &&
      (index === 0 || candle.t > candles[index - 1]!.t),
  )
  if (!fits) throw venue.unexpected(ANSWER.candles)
}

/**
 * The candles of one `candleSnapshot` request, checked, as the rows whose open time is inside `bounds`. The venue also
 * gives the candle that was open at `bounds.from` when it opened earlier; that candle's time falls in the next, older
 * page, which gives it, so here it is left out.
 */
async function candlesIn(venue: Venue, coin: string, interval: Interval, bounds: Bounds): Promise<Row[]> {
  const candles = await venue.info(
    { type: "candleSnapshot", req: { coin, interval, startTime: bounds.from, endTime: bounds.to } },
    candlesAnswer,
    ANSWER.candles,
  )
  assertCandles(venue, candles, coin, interval)
  return within(
    candles.map((candle): Row => ({ time: candle.t, candle })),
    bounds,
  )
}

function rowOf({ time, candle }: Row): CandlesResult["rows"][number] {
  return [isoTimeMs(time), candle.o, candle.h, candle.l, candle.c, candle.v, candle.n]
}

/** The candle's figure that `better` prefers over the others', as the venue wrote it. */
function extreme(candles: readonly CandleAnswer[], figure: "h" | "l", better: (a: Decimal, b: Decimal) => boolean) {
  return candles.reduce((best, candle) => (better(decimalOf(candle[figure]), decimalOf(best[figure])) ? candle : best))[
    figure
  ]
}

function summaryOf(rows: readonly Row[]): CandlesResult["summary"] {
  const [first] = rows
  const last = rows[rows.length - 1]
  if (!first || !last) return null
  const candles = rows.map(({ candle }) => candle)
  const volume = sum(candles.map((candle) => decimalOf(candle.v)))
  const change = percentChange(decimalOf(last.candle.c), decimalOf(first.candle.o), CHANGE_DECIMALS)
  return {
    open: first.candle.o,
    close: last.candle.c,
    high: extreme(candles, "h", (a, b) => compareDecimals(a, b) > 0),
    low: extreme(candles, "l", (a, b) => compareDecimals(a, b) < 0),
    volume: formatExact(volume),
    trades: candles.reduce((total, candle) => total + candle.n, 0),
    change_pct: change && formatDecimal(change, CHANGE_DECIMALS),
  }
}

/**
 * One page of a coin's candles at `interval`: the newest `limit` (100 by default) of the window at or before the page's
 * end, oldest first. A page is one `candleSnapshot` request that looks back `limit` intervals from that end (a month
 * is taken as 31 days, then cut), or two when it hits a gap: a request that returns no candle inside the page, with
 * the window reaching further back, is asked once more from the window's `start` to the same end, so a gap in a thin
 * market is jumped and never mistaken for the end. `next_cursor` continues with the candles before the page, down to
 * `start`. The window ends now and starts one page before, unless given. The venue, not an estimate, decides what
 * exists: a window that starts before about `now − 5000 × interval length` is still asked for, and `not_read` says
 * that candles before that time cannot be read at this interval. A read over an empty answer ends as `none`, or `cut`
 * where the window starts before that time. A candle of another coin or interval, that closes before it opens or that
 * is out of order is an unexpected answer.
 */
export async function readCandles(venue: Venue, params: CandlesParams): Promise<CandlesResult> {
  const { interval } = params
  const network = venue.network.key
  const limit = params.limit ?? PAGE_DEFAULT_LIMIT
  const step = INTERVAL_MS[interval]
  const lookback = limit * step
  const now = venue.now()
  const cursor =
    params.cursor === undefined ? null : decodeCursor(params.cursor, { method: "candles", network, interval })
  const window = windowOf(params, cursor, { step, lookback }, now)
  const market = await resolveMarket(venue, params.coin, params.dex)
  if (cursor) assertCursorCoin(cursor, market.coin)
  const oldest = oldestKept(interval, now)
  const unread = window.start < oldest
  let bounds = pageBounds(window.start, window.end, lookback)
  let found = await candlesIn(venue, market.coin, interval, bounds)
  if (found.length === 0 && bounds.from > window.start) {
    bounds = { from: window.start, to: bounds.to }
    found = await candlesIn(venue, market.coin, interval, bounds)
  }
  const settled = settlePage(found, bounds, window.start, unread, limit)
  const last = settled.rows[settled.rows.length - 1]
  return {
    ...marketHeader(network, market),
    ...pagedFields(window, settled, { method: "candles", network, coin: market.coin, interval }),
    interval,
    columns: [...CANDLE_COLUMNS],
    rows: settled.rows.map(rowOf),
    forming: last !== undefined && last.candle.T > now,
    summary: summaryOf(settled.rows),
    not_read: unread ? [unreadNote(interval, window.start, oldest)] : [],
  }
}
