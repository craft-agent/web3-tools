import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { ANSWER, indexed } from "./listing.shared"
import { cutText } from "./text"
import { spotListingAnswer, type SpotFiguresAnswer, type SpotTokenDetailAnswer } from "./venue.spot"
import type { Venue } from "./venue"

/** One spot pair with its two tokens and its figures. */
export type SpotPair = {
  /** The venue's name for it, which is what the venue takes: `@107`, or a ticker such as `PURR/USDC`. */
  name: string
  /** The pair's own index, which its asset id is computed from; it is not its place in the list. */
  index: number
  canonical: boolean
  base: SpotTokenDetailAnswer
  quote: SpotTokenDetailAnswer
  /** What the venue gave for the pair, found by its name; `null` when it gave nothing, which is not zero. */
  figures: SpotFiguresAnswer | null
}

/** The venue's spot pairs on one network, in its order. */
export type SpotListing = {
  network: HyperliquidNetwork
  pairs: SpotPair[]
}

/** The pair as a result names it: its tokens' names, `BASE/QUOTE`, each cut. A name alone identifies no token. */
export function pairLabel(pair: SpotPair): string {
  return `${cutText(pair.base.name)}/${cutText(pair.quote.name)}`
}

/**
 * The venue's spot pairs, from one request (`spotMetaAndAssetCtxs`). Tokens are found by their `index` and each pair
 * by the indexes of its two tokens, never by place; a token index, a pair index or a pair name given twice, and a
 * pair whose token the list does not hold, are unexpected. A pair's figures are found by its name among entries that
 * are more than the pairs and in another order; a pair the figures do not name has none (`figures: null`), and one
 * they name twice cannot be told, which is unexpected.
 */
export async function readSpotListing(venue: Venue): Promise<SpotListing> {
  const [meta, figures] = await venue.info({ type: "spotMetaAndAssetCtxs" }, spotListingAnswer, ANSWER.pairs)
  const tokens = indexed(venue, meta.tokens, (token) => token.index, ANSWER.tokens)
  indexed(venue, meta.universe, (pair) => pair.index, ANSWER.pairs)
  indexed(venue, meta.universe, (pair) => pair.name, ANSWER.pairs)
  const figuresByCoin = new Map<string, SpotFiguresAnswer[]>()
  for (const entry of figures) figuresByCoin.set(entry.coin, [...(figuresByCoin.get(entry.coin) ?? []), entry])
  const pairs = meta.universe.map((pair): SpotPair => {
    const base = tokens.get(pair.tokens[0])
    const quote = tokens.get(pair.tokens[1])
    const found = figuresByCoin.get(pair.name) ?? []
    if (!base || !quote || found.length > 1) throw venue.unexpected(ANSWER.pairs)
    return { name: pair.name, index: pair.index, canonical: pair.isCanonical, base, quote, figures: found[0] ?? null }
  })
  return { network: venue.network, pairs }
}
