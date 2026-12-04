import { ToolError } from "../errors"
import { isoTimeMs } from "../time"
import { assertCursorCoin, decodeCursor } from "./cursor"
import { PERCENT, divideByWhole, formatDecimal, formatExact, sum, times } from "./decimal"
import { ANSWER } from "./listing.shared"
import { FUNDING_COLUMNS, type FundingResult } from "./read.funding.schema"
import { FUNDING_PERIODS_PER_YEAR } from "./read.markets"
import { marketHeader } from "./read.header"
import { HOUR_MS, PAGE_DEFAULT_LIMIT, pageBounds, pagedFields, settlePage, windowOf, within } from "./read.window"
import { resolveMarket } from "./resolve"
import { decimalOf } from "./venue.decimal"
import { FUNDING_ROWS_CAP, fundingAnswer, type FundingRowAnswer } from "./venue.funding"
import type { Venue } from "./venue"

/** The figures a mean rate and the percentages are shown to. */
const RATE_DECIMALS = 10
const PERCENT_DECIMALS = 2

/** The arguments `funding` takes besides the network, as the tool checked their shapes. */
export type FundingParams = {
  coin: string
  dex?: string
  start?: string
  end?: string
  limit?: number
  cursor?: string
}

/** A funding row with the time a page is cut by. */
type Row = { time: number; row: FundingRowAnswer }

/** Refuses, as an unexpected answer, rows of another coin or rows that are not ascending in time. */
function assertRows(venue: Venue, rows: readonly FundingRowAnswer[], coin: string): void {
  const fits = rows.every((row, index) => row.coin === coin && (index === 0 || row.time > rows[index - 1]!.time))
  if (!fits) throw venue.unexpected(ANSWER.funding)
}

function summaryOf(rows: readonly Row[]): FundingResult["summary"] {
  const last = rows[rows.length - 1]
  if (!last) return null
  const hours = BigInt(rows.length)
  const rates = rows.map(({ row }) => decimalOf(row.fundingRate))
  const total = sum(rates)
  const positive = BigInt(rates.filter((rate) => rate.units > 0n).length)
  return {
    hours: rows.length,
    mean_rate: formatDecimal(divideByWhole(total, hours, RATE_DECIMALS), RATE_DECIMALS),
    mean_apr_pct: formatDecimal(
      divideByWhole(times(total, FUNDING_PERIODS_PER_YEAR * PERCENT), hours, PERCENT_DECIMALS),
      PERCENT_DECIMALS,
    ),
    positive_share_pct: formatDecimal(
      divideByWhole({ units: positive * PERCENT, scale: 0 }, hours, PERCENT_DECIMALS),
      PERCENT_DECIMALS,
    ),
    latest: { time: isoTimeMs(last.time), rate: last.row.fundingRate },
    sum_rate: formatExact(total),
  }
}

/**
 * What a response that filled the venue's cap with rows stopping short of the page's `end` leaves unread: the venue
 * fills a response from the start of the window, so the rows after the last one are then missing. A page asks for few
 * enough hours that this does not happen unless the venue's rows are denser than hourly.
 */
function capNote(fetched: readonly FundingRowAnswer[], end: number): string[] {
  const last = fetched[fetched.length - 1]
  if (fetched.length < FUNDING_ROWS_CAP || last === undefined || last.time + HOUR_MS > end) return []
  return [
    `The venue answers at most ${FUNDING_ROWS_CAP} funding rows a request and this page filled that, so rows after ${isoTimeMs(last.time)} up to ${isoTimeMs(end)} may be missing.`,
  ]
}

/**
 * One page of a perp's hourly funding: the newest `limit` (100 by default) rows of the window at or before the page's
 * end, oldest first, from one `fundingHistory` request. The request looks back `limit` hours, but at most 499, so that
 * it holds at most 500 rows (the most the venue answers), whichever way its bounds fall on the hour. `next_cursor`
 * continues with the rows before the page, down to `start`. The window ends now and starts one page before, unless
 * given. A spot pair is `invalid_argument`: spot has no funding. A response that filled the venue's cap short of the
 * page's end is said in `not_read`. A row of another coin or out of order is an unexpected answer.
 */
export async function readFunding(venue: Venue, params: FundingParams): Promise<FundingResult> {
  const network = venue.network.key
  const limit = params.limit ?? PAGE_DEFAULT_LIMIT
  const lookback = Math.min(limit, FUNDING_ROWS_CAP - 1) * HOUR_MS
  const cursor =
    params.cursor === undefined ? null : decodeCursor(params.cursor, { method: "funding", network, interval: null })
  const window = windowOf(params, cursor, { step: HOUR_MS, lookback }, venue.now())
  const market = await resolveMarket(venue, params.coin, params.dex)
  if (market.kind === "spot") {
    throw new ToolError("invalid_argument", "A spot pair has no funding; name a perp, or read its book or candles.")
  }
  if (cursor) assertCursorCoin(cursor, market.coin)
  const bounds = pageBounds(window.start, window.end, lookback)
  const fetched = await venue.info(
    { type: "fundingHistory", coin: market.coin, startTime: bounds.from, endTime: bounds.to },
    fundingAnswer,
    ANSWER.funding,
  )
  assertRows(venue, fetched, market.coin)
  const inside = within(
    fetched.map((row): Row => ({ time: row.time, row })),
    bounds,
  )
  const settled = settlePage(inside, bounds, window.start, false, limit)
  return {
    ...marketHeader(network, market),
    ...pagedFields(window, settled, { method: "funding", network, coin: market.coin, interval: null }),
    columns: [...FUNDING_COLUMNS],
    rows: settled.rows.map(({ time, row }) => [isoTimeMs(time), row.fundingRate, row.premium]),
    summary: summaryOf(settled.rows),
    not_read: capNote(fetched, bounds.to),
  }
}
