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

/**
 * The market `coin` names, found in the venue's listing before the venue is asked about it, by its form: `@N` or a
 * name with `/` is a spot pair (`resolveSpotPair`; one request); a name with `:` is a builder dex's perp
 * (`<dex>:<COIN>`, where `dex`, when also given, must name the same dex); any other is a perp of the own dex, or of
 * `dex` when given (`dex` `xyz` and `GOLD` is `xyz:GOLD`). A perp is matched by its exact name and may be delisted
 * (`delisted`). A spot name with `dex` is `invalid_argument` before any request.
 */
export async function resolveMarket(venue: Venue, coin: string, dex?: string): Promise<ResolvedMarket> {
  if (isSpotName(coin)) {
    if (dex !== undefined) throw new ToolError("invalid_argument", "A spot pair belongs to no dex; leave `dex` out.")
    const pair = resolveSpotPair(await readSpotListing(venue), coin)
    return {
      kind: "spot",
      coin: pair.name,
      asset: spotAssetId(pair.index),
      sz_decimals: pair.base.szDecimals,
      price_decimals: spotPriceDecimals(pair.base.szDecimals),
      pair,
    }
  }
  const target = perpTarget(coin, dex)
  const listing = await readPerpDex(venue, target.dex)
  const market = findPerpMarket(venue, listing, target.name)
  return {
    kind: "perp",
    coin: market.coin,
    asset: market.asset,
    sz_decimals: market.szDecimals,
    price_decimals: perpPriceDecimals(market.szDecimals),
    delisted: market.delisted,
    dex: { index: listing.dex.index, name: listing.dex.name },
  }
}
