import { isoTimeMs } from "../time"
import {
  add,
  compareDecimals,
  formatDecimal,
  formatExact,
  halve,
  multiply,
  ratio,
  subtract,
  sum,
  type Decimal,
} from "./decimal"
import { ANSWER } from "./listing.shared"
import type { BookLevelView, BookResult } from "./read.book.schema"
import { marketHeader } from "./read.header"
import { resolveMarket } from "./resolve"
import { BOOK_SIDE_CAP, bookAnswer, type BookLevelAnswer } from "./venue.book"
import { decimalOf } from "./venue.decimal"
import type { Venue } from "./venue"

/** How many levels a side shows when the call gives no `levels`. */
export const DEFAULT_LEVELS = 10

/** The most levels a call may ask for: all the venue gives. */
export const MAX_LEVELS = BOOK_SIDE_CAP

/** The fewest and the most significant figures the venue merges price levels to. */
export const MIN_SIG_FIGS = 2
export const MAX_SIG_FIGS = 5

/** The figures a notional and a spread in basis points are shown to. */
const FIGURE_DECIMALS = 2

/** A spread over the mid is shown in basis points: ten thousandths. */
const BASIS_POINTS = 10_000n

/** The arguments `book` takes besides the network, as the tool checked their shapes. */
export type BookParams = { coin: string; dex?: string; levels?: number; sig_figs?: number }

/** A level with its exact price and size. */
type Measured = { level: BookLevelAnswer; price: Decimal; size: Decimal }

type Depth = NonNullable<BookResult["depth"]["bids"]>

function isPositive(value: Decimal): boolean {
  return value.units > 0n
}

function levelView({ level }: Measured): BookLevelView {
  return { price: level.px, size: level.sz, orders: level.n }
}

/** The sizes and the notional (price times size) of `levels`, summed exactly; `null` for none, which is not 0. */
function depthOf(levels: readonly Measured[]): Depth | null {
  if (levels.length === 0) return null
  const size = sum(levels.map((level) => level.size))
  const notional = sum(levels.map((level) => multiply(level.price, level.size)))
  return { size: formatExact(size), notional: formatDecimal(notional, FIGURE_DECIMALS) }
}

/**
 * The order book of one market, from the listing the coin is resolved in and one `l2Book` request. The first `levels`
 * (10 by default) of each side are shown, best first, and the levels the venue gave beyond them are counted; a side the
 * venue filled to its cap says so, since deeper levels exist that no read sees. The mid, spread and depth are computed
 * exactly from the venue's decimals; a side with no level gives `null` for what needs it, and a book whose best bid is
 * not below its best ask is returned as it is, `crossed`. An answer for another coin, or a level whose price or size is
 * not above 0, is unexpected.
 */
export async function readBook(venue: Venue, params: BookParams): Promise<BookResult> {
  const market = await resolveMarket(venue, params.coin, params.dex)
  const sigFigs = params.sig_figs
  const answer = await venue.info(
    { type: "l2Book", coin: market.coin, ...(sigFigs === undefined ? {} : { nSigFigs: sigFigs }) },
    bookAnswer,
    ANSWER.book,
  )
  if (answer.coin !== market.coin) throw venue.unexpected(ANSWER.book)
  const [bids, asks] = answer.levels.map((side) =>
    side.map((level): Measured => ({ level, price: decimalOf(level.px), size: decimalOf(level.sz) })),
  ) as [Measured[], Measured[]]
  if ([...bids, ...asks].some(({ price, size }) => !isPositive(price) || !isPositive(size))) {
    throw venue.unexpected(ANSWER.book)
  }
  const shown = params.levels ?? DEFAULT_LEVELS
  const bidsShown = bids.slice(0, shown)
  const asksShown = asks.slice(0, shown)
  const bestBid = bids[0]
  const bestAsk = asks[0]
  const mid = bestBid && bestAsk ? halve(add(bestBid.price, bestAsk.price)) : null
  const spread = bestBid && bestAsk ? subtract(bestAsk.price, bestBid.price) : null
  const spreadBps = spread && mid && ratio(spread, mid, BASIS_POINTS, FIGURE_DECIMALS)
  return {
    ...marketHeader(venue.network.key, market),
    time: isoTimeMs(answer.time),
    ...(sigFigs === undefined ? {} : { sig_figs: sigFigs }),
    bids: bidsShown.map(levelView),
    asks: asksShown.map(levelView),
    levels_omitted: { bids: bids.length - bidsShown.length, asks: asks.length - asksShown.length },
    venue_cap_reached: { bids: bids.length >= BOOK_SIDE_CAP, asks: asks.length >= BOOK_SIDE_CAP },
    best_bid: bestBid?.level.px ?? null,
    best_ask: bestAsk?.level.px ?? null,
    mid: mid && formatExact(mid),
    spread: spread && formatExact(spread),
    spread_bps: spreadBps && formatDecimal(spreadBps, FIGURE_DECIMALS),
    crossed: bestBid !== undefined && bestAsk !== undefined && compareDecimals(bestBid.price, bestAsk.price) >= 0,
    depth: { bids: depthOf(bidsShown), asks: depthOf(asksShown) },
  }
}
