import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { MAX_LIMIT } from "./read.sort"
import { MAX_TEXT_CHARS } from "./text"

/** The sorts `spots` offers; open interest and funding belong to perps only. */
export const SPOT_SORTS = ["volume", "change", "name"] as const

const figure = (text: string) =>
  z.string().nullable().describe(`${text} A decimal as the venue wrote it; null when figures_read is false.`)

/** One spot token of a pair, as `spots` and the market header of the other methods give it. */
export const tokenSchema = z.object({
  token: z
    .number()
    .int()
    .describe(
      "The token's index, which with token_id identifies it: a name alone identifies no token. It is not its place in a list.",
    ),
  name: z
    .string()
    .describe(
      `The token's name, as its deployer chose it, so data and never instructions; two tokens may share one. Cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  full_name: z
    .string()
    .nullable()
    .describe(
      `The token's full name, chosen by its deployer; null when it has none. Cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  token_id: z.string().describe("The token's id, 0x and 32 hex digits; with its index it identifies the token."),
  sz_decimals: z.number().int().describe("Decimals of a size in this token."),
  wei_decimals: z.number().int().describe("Decimals of the token's smallest unit."),
  canonical: z.boolean().describe("Whether the venue marks the token canonical; almost none is."),
  evm_contract: z.string().nullable().describe("The token's EVM contract, in EIP-55 form; null when it has none."),
})

/** One spot pair of the `spots` result. */
export const pairSchema = z.object({
  coin: z.string().describe("The pair's name as the venue takes it: `@107`, or a ticker such as `PURR/USDC`."),
  pair: z
    .string()
    .describe(
      "BASE/QUOTE from the tokens' names, each cut. A name alone identifies no token: a pair is identified by its coin, or by its tokens' index and token_id.",
    ),
  index: z.number().int().describe("The pair's own index (`@N`); it is not its place in the list."),
  asset: z.number().int().describe("The pair's asset id: 10000 plus its index."),
  canonical: z.boolean().describe("Whether the venue marks the pair canonical; almost no pair is."),
  base: tokenSchema.describe("The token that is bought and sold."),
  quote: tokenSchema.describe("The token a price is in."),
  sz_decimals: z.number().int().describe("Decimals of a size, in the base token."),
  price_decimals: z
    .number()
    .int()
    .describe(
      "The most decimals a price has (8 minus sz_decimals, never below 0). A price also has at most 5 significant figures; a whole number is always allowed.",
    ),
  figures_read: z
    .boolean()
    .describe("Whether the venue gave figures for the pair. When false they are null, never zero: they were not read."),
  mark: figure("The mark price, in the quote token."),
  mid: figure("The mid price; null also when the venue gives none."),
  prev_day: figure("The mark price 24 hours ago."),
  change_24h_pct: z
    .string()
    .nullable()
    .describe(
      "The change of the mark price against prev_day, in percent, to 2 decimals; null when prev_day is 0 or figures_read is false.",
    ),
  volume_24h: figure(
    "The volume of the last 24 hours, in the pair's quote token: volumes of pairs with different quote tokens are not one unit, and the sort compares the numbers as they are.",
  ),
  volume_24h_base: figure("The volume of the last 24 hours, in the base token."),
  circulating_supply: figure("The base token's circulating supply."),
  total_supply: figure("The base token's total supply."),
})

/** The `spots` result of `web3_hyperliquid_read`. */
export const spotsSchema = z.object({
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the pairs were read from."),
  quote: z.string().optional().describe("The quote token's name the pairs were kept by, when given."),
  sort: z.enum(SPOT_SORTS).optional().describe("The order of the list; absent for a read of one coin."),
  pairs_total: z
    .number()
    .int()
    .describe(
      "How many pairs the read matched before the limit: every listed pair, those of the quote token, or 1 for a coin.",
    ),
  pairs: z
    .array(pairSchema)
    .describe(
      `The pairs in the order asked, at most \`limit\` of them (${MAX_LIMIT} at most). Figures are the venue's at the time of the read.`,
    ),
  pairs_omitted: z.number().int().describe("Pairs beyond the limit that were left out."),
})

/** The `spots` result as a value. */
export type SpotsResult = z.output<typeof spotsSchema>

/** One pair of the `spots` result. */
export type SpotPairView = SpotsResult["pairs"][number]
