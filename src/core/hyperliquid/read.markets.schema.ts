import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { MAX_LIMIT, SORTS } from "./read.sort"
import { MAX_TEXT_CHARS } from "./text"

const figure = (text: string) => z.string().describe(`${text} A decimal as the venue wrote it.`)
const nullableFigure = (text: string) => figure(text).nullable()

const marketSchema = z.object({
  coin: z
    .string()
    .describe("The market's name as the venue takes it: `BTC` on the own dex, `xyz:GOLD` on a builder dex."),
  asset: z
    .number()
    .int()
    .describe(
      "The market's asset id, computed from its dex and its place in the dex's list; delisted markets keep theirs.",
    ),
  sz_decimals: z.number().int().describe("Decimals of a size, in the coin."),
  price_decimals: z
    .number()
    .int()
    .describe(
      "The most decimals a price has (6 minus sz_decimals). A price also has at most 5 significant figures; a whole number is always allowed.",
    ),
  max_leverage: z.number().int().describe("The highest leverage the venue allows on the market."),
  margin_mode: z
    .string()
    .describe(
      `\`normal\` (cross or isolated), \`no_cross\`, \`strict_isolated\`, \`isolated_only\` (the venue's older flag), or another word of the venue's as it wrote it, cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  delisted: z
    .boolean()
    .describe("Whether the market is delisted: it keeps its place and asset id, and has no mid price."),
  mark: figure("The mark price."),
  mid: nullableFigure("The mid price; null when the venue gives none, as for a delisted market."),
  oracle: figure("The oracle price."),
  prev_day: figure("The mark price 24 hours ago."),
  change_24h_pct: z
    .string()
    .nullable()
    .describe("The change of the mark price against prev_day, in percent, to 2 decimals; null when prev_day is 0."),
  volume_24h: figure("The notional volume of the last 24 hours, in the dex's collateral token."),
  volume_24h_base: figure("The volume of the last 24 hours, in the coin."),
  open_interest: figure("The open interest, in the coin."),
  open_interest_notional: z
    .string()
    .describe(
      "open_interest times mark, in the dex's collateral token, to 2 decimals; computed here, not the venue's.",
    ),
  funding: figure("The current funding rate per hour."),
  funding_apr_pct: z
    .string()
    .describe(
      "The current hourly funding rate annualized (times 24, 365 and 100), in percent to 2 decimals. It is the rate now, compounded by nothing and no forecast: funding changes every hour.",
    ),
  premium: nullableFigure("The premium of the mark over the oracle; null when the venue gives none."),
  impact_bid: nullableFigure("The price a market sell of the venue's impact size would reach; null when absent."),
  impact_ask: nullableFigure("The price a market buy of the venue's impact size would reach; null when absent."),
})

/** The `markets` result of `web3_hyperliquid_read`. */
export const marketsSchema = z.object({
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the markets were read from."),
  dex: z
    .object({
      index: z.number().int().describe("The dex's place in the venue's list; 0 for the own dex."),
      name: z
        .string()
        .nullable()
        .describe(
          `The dex's name (null for the own dex), chosen by its deployer; cut to ${MAX_TEXT_CHARS} characters.`,
        ),
    })
    .describe("The dex the markets belong to."),
  collateral_token: z
    .number()
    .int()
    .describe("The spot token's index the dex's margin and notional volume are in; method dexs names it."),
  sort: z.enum(SORTS).optional().describe("The order of the list; absent for a read of one coin."),
  listed: z.number().int().describe("How many of the dex's markets are not delisted."),
  delisted: z.number().int().describe("How many of the dex's markets are delisted."),
  markets: z
    .array(marketSchema)
    .describe(
      `Without \`coin\`, the markets that are not delisted in the order asked, at most \`limit\` of them (${MAX_LIMIT} at most); with \`coin\`, that market, delisted or not. Figures are the venue's at the time of the read.`,
    ),
  markets_omitted: z.number().int().describe("Markets beyond the limit that were left out."),
})

/** The `markets` result as a value. */
export type MarketsResult = z.output<typeof marketsSchema>

/** One market of the `markets` result. */
export type MarketView = MarketsResult["markets"][number]
