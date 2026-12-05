import { ToolError } from "../errors"
import { spotAssetId } from "./assets"
import { readPerpDex } from "./listing.perps"
import { readSpotListing, type SpotPair } from "./listing.spot"
import { perpPriceDecimals, spotPriceDecimals } from "./price"
import { findPerpMarket, isSpotName, perpTarget } from "./resolve.perp"
import { resolveSpotPair } from "./resolve.spot"
import type { Venue } from "./venue"

type Resolved = {
  /** The name the venue takes for the market (`BTC`, `xyz:GOLD`, `@107`, `PURR/USDC`). */
  coin: string
  asset: number
  sz_decimals: number
  /** The most decimals a price has; a price also has at most 5 significant figures, and a whole number is allowed. */
  price_decimals: number
}

/** A perp market of a dex. */
export type ResolvedPerp = Resolved & {
  kind: "perp"
  delisted: boolean
  dex: { index: number; name: string | null }
}

/** A spot pair, with its tokens. */
export type ResolvedSpot = Resolved & { kind: "spot"; pair: SpotPair }

/** The market a caller's coin names. */
export type ResolvedMarket = ResolvedPerp | ResolvedSpot

/** The mid and the mark price the venue lists for a market, as it wrote them; `null` where it lists none (a delisted perp has no mid). */
export type ListedPrices = { mid: string | null; mark: string | null }

/** What a perp's listing says of its leverage: the most it takes and its margin mode, worded as `listing.perps.ts` words it. */
export type PerpLimits = { maxLeverage: number; marginMode: string }

/**
 * A resolved market with the prices its listing carried, the token a perp's dex holds its margin in and a perp's
 * leverage limits (`null` for both of a spot pair).
 */
export type ListedMarket = {
  market: ResolvedMarket
  prices: ListedPrices
  collateralToken: number | null
  limits: PerpLimits | null
}

/**
 * The market `coin` names, found in the venue's listing before the venue is asked about it, by its form: `@N` or a
 * name with `/` is a spot pair (`resolveSpotPair`; one request); a name with `:` is a builder dex's perp
 * (`<dex>:<COIN>`, where `dex`, when also given, must name the same dex); any other is a perp of the own dex, or of
 * `dex` when given (`dex` `xyz` and `GOLD` is `xyz:GOLD`). A perp is matched by its exact name and may be delisted
 * (`delisted`). A spot name with `dex` is `invalid_argument` before any request. The prices come from the same
 * answer, so they are as old as the market.
 */
export async function resolveListedMarket(venue: Venue, coin: string, dex?: string): Promise<ListedMarket> {
  if (isSpotName(coin)) {
    if (dex !== undefined) throw new ToolError("invalid_argument", "A spot pair belongs to no dex; leave `dex` out.")
    const pair = resolveSpotPair(await readSpotListing(venue), coin)
    return {
      market: {
        kind: "spot",
        coin: pair.name,
        asset: spotAssetId(pair.index),
        sz_decimals: pair.base.szDecimals,
        price_decimals: spotPriceDecimals(pair.base.szDecimals),
        pair,
      },
      prices: { mid: pair.figures?.midPx ?? null, mark: pair.figures?.markPx ?? null },
      collateralToken: null,
      limits: null,
    }
  }
  const target = perpTarget(coin, dex)
  const listing = await readPerpDex(venue, target.dex)
  const market = findPerpMarket(venue, listing, target.name)
  return {
    market: {
      kind: "perp",
      coin: market.coin,
      asset: market.asset,
      sz_decimals: market.szDecimals,
      price_decimals: perpPriceDecimals(market.szDecimals),
      delisted: market.delisted,
      dex: { index: listing.dex.index, name: listing.dex.name },
    },
    prices: { mid: market.figures.midPx, mark: market.figures.markPx },
    collateralToken: listing.dex.collateral_token,
    limits: { maxLeverage: market.maxLeverage, marginMode: market.marginMode },
  }
}

/** The market `coin` names; see {@link resolveListedMarket}. */
export async function resolveMarket(venue: Venue, coin: string, dex?: string): Promise<ResolvedMarket> {
  return (await resolveListedMarket(venue, coin, dex)).market
}
