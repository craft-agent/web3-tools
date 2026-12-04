import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS, type HyperliquidNetworkKey } from "../chains/hyperliquid"
import { pairLabel } from "./listing.spot"
import { marketsSchema } from "./read.markets.schema"
import { pairSchema, tokenSchema } from "./read.spots.schema"
import type { ResolvedMarket } from "./resolve"
import { cutText } from "./text"

const tokenRefSchema = tokenSchema.pick({ token: true, token_id: true })

/** What `book`, `candles` and `funding` name about the market they read; each result extends it. */
export const marketHeaderSchema = z.object({
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the market was read from."),
  coin: z
    .string()
    .describe(
      "The market's name as the venue takes it: `BTC` on the own dex, `xyz:GOLD` on a builder dex, `@107` or `PURR/USDC` for a spot pair.",
    ),
  kind: z.enum(["perp", "spot"]).describe("Whether the market is a perp or a spot pair."),
  asset: z.number().int().describe("The market's asset id, computed from its dex or its pair index."),
  sz_decimals: z.number().int().describe("Decimals of a size, in the coin (a spot pair's base token)."),
  price_decimals: z
    .number()
    .int()
    .describe(
      "The most decimals a price has. A price also has at most 5 significant figures; a whole number is always allowed.",
    ),
  dex: marketsSchema.shape.dex.optional().describe("A perp: the dex it belongs to; absent for a spot pair."),
  delisted: z.boolean().optional().describe("A perp: whether it is delisted; absent for a spot pair."),
  pair: pairSchema.shape.pair.optional().describe("A spot pair: BASE/QUOTE from its tokens' names; absent for a perp."),
  base: tokenRefSchema.optional().describe("A spot pair: its base token, by index and id; absent for a perp."),
  quote: tokenRefSchema.optional().describe("A spot pair: its quote token, by index and id; absent for a perp."),
})

/** The market header of a result. */
export type MarketHeader = z.output<typeof marketHeaderSchema>

/** The header of `market`, read on `network`: the names the venue and the listing gave, cut where a stranger chose them. */
export function marketHeader(network: HyperliquidNetworkKey, market: ResolvedMarket): MarketHeader {
  const head = {
    network,
    coin: cutText(market.coin),
    asset: market.asset,
    sz_decimals: market.sz_decimals,
    price_decimals: market.price_decimals,
  }
  if (market.kind === "perp") {
    const { index, name } = market.dex
    return {
      ...head,
      kind: "perp",
      dex: { index, name: name && cutText(name) },
      delisted: market.delisted,
    }
  }
  const { pair } = market
  return {
    ...head,
    kind: "spot",
    pair: pairLabel(pair),
    base: { token: pair.base.index, token_id: pair.base.tokenId },
    quote: { token: pair.quote.index, token_id: pair.quote.tokenId },
  }
}
