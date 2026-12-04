import { ToolError } from "../errors"
import { spotAssetId } from "./assets"
import { candidateDetails } from "./candidates"
import { absolute, formatDecimal, percentChange, type Decimal } from "./decimal"
import { checksummed } from "./listing.shared"
import { pairLabel, readSpotListing, type SpotListing, type SpotPair } from "./listing.spot"
import { spotPriceDecimals } from "./price"
import { SPOT_SORTS, type SpotPairView, type SpotsResult } from "./read.spots.schema"
import { DEFAULT_LIMIT, DEFAULT_SORT, byText, capped, largestFirst, type Sort } from "./read.sort"
import { resolveSpotPair } from "./resolve.spot"
import { cutText, echoText } from "./text"
import { decimalOf } from "./venue.decimal"
import type { SpotTokenDetailAnswer } from "./venue.spot"
import type { Venue } from "./venue"

/** The figure a percentage is shown to. */
const CHANGE_DECIMALS = 2

/** The arguments `spots` takes besides the network, as the tool checked their shapes. */
export type SpotsParams = { coin?: string; quote?: string; sort?: Sort; limit?: number }

/** A pair with the exact values a sort compares and a view shows. */
type Measured = {
  pair: SpotPair
  label: string
  volume: Decimal | null
  change: Decimal | null
}

type SpotSort = (typeof SPOT_SORTS)[number]

const COMPARATORS: Readonly<Record<SpotSort, (a: Measured, b: Measured) => number>> = {
  volume: (a, b) => largestFirst(a.volume, b.volume),
  change: (a, b) => largestFirst(a.change && absolute(a.change), b.change && absolute(b.change)),
  name: (a, b) => byText(a.label, b.label),
}

function isSpotSort(sort: Sort): sort is SpotSort {
  return (SPOT_SORTS as readonly string[]).includes(sort)
}

function tokenView(token: SpotTokenDetailAnswer): SpotPairView["base"] {
  return {
    token: token.index,
    name: cutText(token.name),
    full_name: token.fullName === null ? null : cutText(token.fullName),
    token_id: token.tokenId,
    sz_decimals: token.szDecimals,
    wei_decimals: token.weiDecimals,
    canonical: token.isCanonical,
    evm_contract: checksummed(token.evmContract?.address),
  }
}

function measure(pair: SpotPair): Measured {
  const { figures } = pair
  return {
    pair,
    label: pairLabel(pair),
    volume: figures && decimalOf(figures.dayNtlVlm),
    change: figures && percentChange(decimalOf(figures.markPx), decimalOf(figures.prevDayPx), CHANGE_DECIMALS),
  }
}

function viewOf({ pair, label, change }: Measured): SpotPairView {
  const { figures } = pair
  return {
    coin: cutText(pair.name),
    pair: label,
    index: pair.index,
    asset: spotAssetId(pair.index),
    canonical: pair.canonical,
    base: tokenView(pair.base),
    quote: tokenView(pair.quote),
    sz_decimals: pair.base.szDecimals,
    price_decimals: spotPriceDecimals(pair.base.szDecimals),
    figures_read: figures !== null,
    mark: figures?.markPx ?? null,
    mid: figures?.midPx ?? null,
    prev_day: figures?.prevDayPx ?? null,
    change_24h_pct: change && formatDecimal(change, CHANGE_DECIMALS),
    volume_24h: figures?.dayNtlVlm ?? null,
    volume_24h_base: figures?.dayBaseVlm ?? null,
    circulating_supply: figures?.circulatingSupply ?? null,
    total_supply: figures?.totalSupply ?? null,
  }
}

/** Refuses, before any request, a `coin` given with the arguments of a list. */
function assertCoherent(params: SpotsParams): void {
  const { coin, quote, sort, limit } = params
  if (coin !== undefined && (quote !== undefined || sort !== undefined || limit !== undefined)) {
    throw new ToolError(
      "invalid_argument",
      "A read of one `coin` takes no `quote`, `sort` or `limit`; those narrow, order and cap a list.",
    )
  }
}

/** The sort asked, or the default; one that spot pairs cannot have (open interest, funding) is `invalid_argument`. */
function spotSortOf(sort: Sort | undefined): SpotSort {
  if (sort === undefined) return DEFAULT_SORT
  if (isSpotSort(sort)) return sort
  throw new ToolError(
    "invalid_argument",
    `Method "spots" cannot sort by ${sort}: spot pairs have no ${sort === "funding" ? "funding" : "open interest"}; sort by ${SPOT_SORTS.join(", ")}.`,
  )
}

/**
 * The pairs whose quote token is named exactly `quote`. None is `not_found`; its message names no token, and its
 * `details.candidates` are the quote tokens whose names differ from it only in case.
 */
function quotedIn(listing: SpotListing, quote: string): SpotPair[] {
  const pairs = listing.pairs.filter((pair) => pair.quote.name === quote)
  if (pairs.length > 0) return pairs
  const lower = quote.toLowerCase()
  const alike = new Map<number, SpotTokenDetailAnswer>()
  for (const pair of listing.pairs) if (pair.quote.name.toLowerCase() === lower) alike.set(pair.quote.index, pair.quote)
  const candidates = [...alike.values()].map((token) => ({
    token: token.index,
    name: cutText(token.name),
    token_id: token.tokenId,
  }))
  throw new ToolError(
    "not_found",
    `No spot pair on ${listing.network.name} has a quote token named "${echoText(quote)}"; names are case-sensitive.`,
    { details: candidateDetails(candidates) },
  )
}

/**
 * The spot pairs, each with its two tokens and its figures, from one request. With `coin` (resolved by
 * `resolveSpotPair`) the one pair is returned; otherwise the pairs, kept by `quote` (the quote token's exact name) and
 * ordered by `sort` (`volume` by default; change by its absolute value; a pair with no figures last), at most `limit`
 * (20 by default). A pair the venue gave no figures for is returned with `figures_read: false` and null figures.
 */
export async function readSpots(venue: Venue, params: SpotsParams): Promise<SpotsResult> {
  assertCoherent(params)
  const sort = spotSortOf(params.sort)
  const listing = await readSpotListing(venue)
  const network = venue.network.key
  if (params.coin !== undefined) {
    return {
      network,
      pairs_total: 1,
      pairs: [viewOf(measure(resolveSpotPair(listing, params.coin)))],
      pairs_omitted: 0,
    }
  }
  const compare = COMPARATORS[sort]
  const kept = params.quote === undefined ? listing.pairs : quotedIn(listing, params.quote)
  const ordered = kept
    .map(measure)
    .sort((a, b) => compare(a, b) || byText(a.label, b.label) || a.pair.index - b.pair.index)
  const { shown, omitted } = capped(ordered, params.limit ?? DEFAULT_LIMIT)
  return {
    network,
    ...(params.quote === undefined ? {} : { quote: cutText(params.quote) }),
    sort,
    pairs_total: ordered.length,
    pairs: shown.map(viewOf),
    pairs_omitted: omitted,
  }
}
