import { ANSWER } from "./listing.shared"
import type { ListedMarket } from "./resolve"
import { cutText } from "./text"
import { spotMetaAnswer } from "./venue.dexs"
import type { Venue } from "./venue"

/** The token with this index is USDC on every network, and the margin of the venue's own dex. */
const USDC_TOKEN_INDEX = 0
const USDC_NAME = "USDC"

/** The token an order's notional is in; a builder dex's margin token that is not USDC is found among the spot tokens. */
export async function quoteTokenOf(venue: Venue, { market, collateralToken }: ListedMarket): Promise<string> {
  if (market.kind === "spot") return cutText(market.pair.quote.name)
  if (collateralToken === USDC_TOKEN_INDEX) return USDC_NAME
  const { tokens } = await venue.info({ type: "spotMeta" }, spotMetaAnswer, ANSWER.tokens)
  const token = tokens.find((entry) => entry.index === collateralToken)
  if (!token) throw venue.unexpected(ANSWER.tokens)
  return cutText(token.name)
}
