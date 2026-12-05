import { ToolError } from "../errors"
import { perpAssetId } from "./assets"
import { candidateDetails } from "./candidates"
import { ANSWER, marketNamesFit } from "./listing.shared"
import { cutText, echoText } from "./text"
import { perpDexsAnswer, type PerpDexAnswer } from "./venue.dexs"
import { perpListingAnswer, type PerpFiguresAnswer, type PerpMarketAnswer } from "./venue.perps"
import type { InfoRequest, Venue } from "./venue"

const NO_CROSS_MARGIN_MODE = "no_cross"

/** The mode of a market whose isolated margin cannot be removed once it is added. */
export const STRICT_ISOLATED_MARGIN_MODE = "strict_isolated"

/** The margin modes the venue names, by the name it gives, and how a result words them. */
const MARGIN_MODES: ReadonlyMap<string, string> = new Map([
  ["noCross", NO_CROSS_MARGIN_MODE],
  ["strictIsolated", STRICT_ISOLATED_MARGIN_MODE],
])

const NORMAL_MARGIN_MODE = "normal"

/** The mode of a market whose venue sets only the deprecated `onlyIsolated` flag. */
const ISOLATED_ONLY_MARGIN_MODE = "isolated_only"

/** The margin modes that allow no cross margin: a market in one of them takes isolated leverage only. */
export const ISOLATED_ONLY_MARGIN_MODES: readonly string[] = [
  NO_CROSS_MARGIN_MODE,
  STRICT_ISOLATED_MARGIN_MODE,
  ISOLATED_ONLY_MARGIN_MODE,
]

/** One perp market of a dex, joined to its figures. */
export type PerpMarket = {
  /** The venue's name for it, which is what the venue takes (`BTC`, `xyz:GOLD`). */
  coin: string
  /** Its place in the dex's universe, delisted markets included: an asset id is computed from it. */
  index: number
  asset: number
  szDecimals: number
  maxLeverage: number
  /** `normal`, `no_cross`, `strict_isolated`, `isolated_only`, or a word of the venue's own, cut. */
  marginMode: string
  delisted: boolean
  figures: PerpFiguresAnswer
}

/** A perp dex and its markets. */
export type PerpDexListing = {
  dex: { index: number; name: string | null; collateral_token: number }
  markets: PerpMarket[]
}

/** How a market's margin mode is worded: the venue's `marginMode` first, else the deprecated `onlyIsolated`. */
function marginModeOf(market: PerpMarketAnswer): string {
  if (market.marginMode !== undefined) return MARGIN_MODES.get(market.marginMode) ?? cutText(market.marginMode)
  return market.onlyIsolated === true ? ISOLATED_ONLY_MARGIN_MODE : NORMAL_MARGIN_MODE
}

/**
 * The place in `dexs` (the venue's `perpDexs`) of the builder dex named exactly `name`. A name that is not there is
 * `not_found`, listing the dexs whose names differ only in case; a name that two dexs share cannot be told, and is
 * unexpected.
 */
export function findBuilderDex(venue: Venue, dexs: readonly (PerpDexAnswer | null)[], name: string): number {
  const found = dexs.flatMap((dex, index) => (dex !== null && dex.name === name ? [index] : []))
  if (found.length > 1) throw venue.unexpected(ANSWER.dexs)
  const [index] = found
  if (index !== undefined) return index
  const lower = name.toLowerCase()
  const candidates = dexs.flatMap((dex) =>
    dex !== null && dex.name.toLowerCase() === lower ? [cutText(dex.name)] : [],
  )
  throw new ToolError(
    "not_found",
    `No perp dex "${echoText(name)}" on ${venue.network.name}; method dexs lists them.`,
    { details: candidateDetails(candidates) },
  )
}

/** The place in `perpDexs` of the builder dex named exactly `name`, read from the venue; see {@link findBuilderDex}. */
async function builderDexIndex(venue: Venue, name: string): Promise<number> {
  const dexs = await venue.info({ type: "perpDexs" }, perpDexsAnswer, ANSWER.dexs)
  return findBuilderDex(venue, dexs, name)
}

/**
 * The perp dex `dex` names (the venue's own for `null`) with its markets, each joined to its figures. The own dex is
 * one request (`metaAndAssetCtxs`); a builder dex is two, in sequence: `perpDexs` finds its name and index, and a name
 * that is not there never reaches the venue's meta (which answers an unknown dex with a bare 500). The figures carry
 * no name, so the join is by place: the two lists must be as long as each other and every market name must fit its
 * dex, or the answer is unexpected, never a guess.
 */
export async function readPerpDex(venue: Venue, dex: string | null): Promise<PerpDexListing> {
  const index = dex === null ? 0 : await builderDexIndex(venue, dex)
  const request: InfoRequest = dex === null ? { type: "metaAndAssetCtxs" } : { type: "metaAndAssetCtxs", dex }
  const [meta, figures] = await venue.info(request, perpListingAnswer, ANSWER.markets)
  if (meta.universe.length !== figures.length || !marketNamesFit(dex, meta.universe)) {
    throw venue.unexpected(ANSWER.markets)
  }
  return {
    dex: { index, name: dex, collateral_token: meta.collateralToken },
    markets: meta.universe.map((market, place) => ({
      coin: market.name,
      index: place,
      asset: perpAssetId(index, place),
      szDecimals: market.szDecimals,
      maxLeverage: market.maxLeverage,
      marginMode: marginModeOf(market),
      delisted: market.isDelisted === true,
      figures: figures[place] as PerpFiguresAnswer,
    })),
  }
}
