import { ToolError } from "../errors"
import { PERCENT, absolute, formatDecimal, multiply, percentChange, times, type Decimal } from "./decimal"
import { readPerpDex, type PerpMarket } from "./listing.perps"
import { perpPriceDecimals } from "./price"
import { findPerpMarket, isSpotName, perpTarget } from "./resolve.perp"
import type { MarketView, MarketsResult } from "./read.markets.schema"
import { DEFAULT_LIMIT, DEFAULT_SORT, byText, capped, largestFirst, type Sort } from "./read.sort"
import { cutText } from "./text"
import { decimalOf } from "./venue.decimal"
import type { Venue } from "./venue"

/** The figures a percentage, a notional and an annualized rate are shown to. */
const FIGURE_DECIMALS = 2

/** Funding is paid every hour: a year of it is this many payments. */
export const FUNDING_PERIODS_PER_YEAR = 24n * 365n

/** The arguments `markets` takes besides the network, as the tool checked their shapes. */
export type MarketsParams = { dex?: string; coin?: string; sort?: Sort; limit?: number }

/** A market with the exact values a sort compares and a view shows. */
type Measured = {
  market: PerpMarket
  volume: Decimal
  notional: Decimal
  funding: Decimal
  change: Decimal | null
}

const COMPARATORS: Readonly<Record<Sort, (a: Measured, b: Measured) => number>> = {
  volume: (a, b) => largestFirst(a.volume, b.volume),
  open_interest: (a, b) => largestFirst(a.notional, b.notional),
  funding: (a, b) => largestFirst(absolute(a.funding), absolute(b.funding)),
  change: (a, b) => largestFirst(a.change && absolute(a.change), b.change && absolute(b.change)),
  name: (a, b) => byText(a.market.coin, b.market.coin),
}

function measure(market: PerpMarket): Measured {
  const { figures } = market
  const mark = decimalOf(figures.markPx)
  return {
    market,
    volume: decimalOf(figures.dayNtlVlm),
    notional: multiply(decimalOf(figures.openInterest), mark),
    funding: decimalOf(figures.funding),
    change: percentChange(mark, decimalOf(figures.prevDayPx), FIGURE_DECIMALS),
  }
}

function viewOf({ market, notional, funding, change }: Measured): MarketView {
  const { figures } = market
  return {
    coin: cutText(market.coin),
    asset: market.asset,
    sz_decimals: market.szDecimals,
    price_decimals: perpPriceDecimals(market.szDecimals),
    max_leverage: market.maxLeverage,
    margin_mode: market.marginMode,
    delisted: market.delisted,
    mark: figures.markPx,
    mid: figures.midPx,
    oracle: figures.oraclePx,
    prev_day: figures.prevDayPx,
    change_24h_pct: change && formatDecimal(change, FIGURE_DECIMALS),
    volume_24h: figures.dayNtlVlm,
    volume_24h_base: figures.dayBaseVlm,
    open_interest: figures.openInterest,
    open_interest_notional: formatDecimal(notional, FIGURE_DECIMALS),
    funding: figures.funding,
    funding_apr_pct: formatDecimal(times(funding, FUNDING_PERIODS_PER_YEAR * PERCENT), FIGURE_DECIMALS),
    premium: figures.premium,
    impact_bid: figures.impactPxs?.[0] ?? null,
    impact_ask: figures.impactPxs?.[1] ?? null,
  }
}

/** Refuses, before any request, the arguments that cannot describe one read: a coin with a list's own arguments, or a spot name. */
function assertCoherent(params: MarketsParams): void {
  const { coin, sort, limit } = params
  if (coin === undefined) return
  if (sort !== undefined || limit !== undefined) {
    throw new ToolError(
      "invalid_argument",
      "A read of one `coin` takes no `sort` or `limit`; those order and cap a list.",
    )
  }
  if (isSpotName(coin)) {
    throw new ToolError("invalid_argument", "A spot pair is read by method spots, not markets; name a perp here.")
  }
}

/**
 * The perp markets of one dex, each joined to its figures. Without `coin` the markets that are not delisted come in the
 * order `sort` gives (`volume` by default; funding and change by their absolute value; open interest by its notional),
 * at most `limit` (20 by default), and the delisted ones are only counted; with `coin`, that one market is returned,
 * delisted or not, and the dex may come from the coin's own prefix. The percentages and the notional are computed
 * exactly from the venue's decimals; every figure the venue gave is returned as it wrote it.
 */
export async function readMarkets(venue: Venue, params: MarketsParams): Promise<MarketsResult> {
  assertCoherent(params)
  const { coin } = params
  const target = coin === undefined ? { dex: params.dex ?? null, name: null } : perpTarget(coin, params.dex)
  const listing = await readPerpDex(venue, target.dex)
  const delisted = listing.markets.filter((market) => market.delisted).length
  const head = {
    network: venue.network.key,
    dex: { index: listing.dex.index, name: listing.dex.name && cutText(listing.dex.name) },
    collateral_token: listing.dex.collateral_token,
    listed: listing.markets.length - delisted,
    delisted,
  }
  if (target.name !== null) {
    const found = findPerpMarket(venue, listing, target.name)
    return { ...head, markets: [viewOf(measure(found))], markets_omitted: 0 }
  }
  const sort = params.sort ?? DEFAULT_SORT
  const compare = COMPARATORS[sort]
  const ordered = listing.markets
    .filter((market) => !market.delisted)
    .map(measure)
    .sort((a, b) => compare(a, b) || byText(a.market.coin, b.market.coin))
  const { shown, omitted } = capped(ordered, params.limit ?? DEFAULT_LIMIT)
  return { ...head, sort, markets: shown.map(viewOf), markets_omitted: omitted }
}
