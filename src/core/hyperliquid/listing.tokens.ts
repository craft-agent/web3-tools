import { readSpotListing } from "./listing.spot"
import type { SpotTokenDetailAnswer } from "./venue.spot"
import type { Venue } from "./venue"

/** The spot token with this index is USDC on every network. */
export const USDC_TOKEN_INDEX = 0

/** How a message and a ledger row name USDC. */
export const USDC_NAME = "USDC"

/** One spot token of the listing: the details a move needs. */
export interface SpotToken extends Pick<SpotTokenDetailAnswer, "name" | "index" | "weiDecimals"> {
  /** `0x` and 32 lower case hex digits. */
  tokenId: string
}

/**
 * The spot tokens the venue's listing holds: every base and quote token of its pairs, once each by its `index`. A
 * token that no pair names is not listed. One request (`spotMetaAndAssetCtxs`).
 */
export async function readSpotTokens(venue: Venue): Promise<SpotToken[]> {
  const { pairs } = await readSpotListing(venue)
  const byIndex = new Map(pairs.flatMap((pair) => [pair.base, pair.quote]).map((token) => [token.index, token]))
  return [...byIndex.values()].map(({ name, index, weiDecimals, tokenId }) => ({
    name,
    index,
    weiDecimals,
    tokenId: tokenId.toLowerCase(),
  }))
}

/** The token whose id is `tokenId` (lower case), or USDC for `undefined`; `undefined` when the listing holds none. */
export function findToken(tokens: readonly SpotToken[], tokenId: string | undefined): SpotToken | undefined {
  return tokens.find((token) => (tokenId === undefined ? token.index === USDC_TOKEN_INDEX : token.tokenId === tokenId))
}
