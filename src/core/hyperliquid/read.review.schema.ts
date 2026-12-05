import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { MAX_TEXT_CHARS } from "./text"
import { FILLS_KEPT, FILLS_RESPONSE_CAP } from "./venue.fills"
import { HISTORY_CAP_FLOOR } from "./venue.history"

/** The most requests a review makes for the window's fills. */
export const REVIEW_FILLS_REQUESTS = 2

/** The most requests a review makes for the window's funding payments. */
export const REVIEW_PAYMENTS_REQUESTS = 4

/** The most funding payments a review takes from one request: the smallest cap the venue documents. */
export const REVIEW_PAYMENTS_PER_REQUEST = HISTORY_CAP_FLOOR

/** The most fills a review reads: what its requests can hold at the venue's cap. */
export const REVIEW_FILLS_MAX = REVIEW_FILLS_REQUESTS * FILLS_RESPONSE_CAP

/** The most funding payments a review reads. */
export const REVIEW_PAYMENTS_MAX = REVIEW_PAYMENTS_REQUESTS * REVIEW_PAYMENTS_PER_REQUEST

/** The most markets a review lists; the rest is counted. */
export const REVIEW_MARKETS_CAP = 50

/** How many days before `end` a review's window starts when the call gives no `start`. */
export const REVIEW_LOOKBACK_DAYS = 7

const tokenAmountSchema = z.object({
  token: z.string().describe(`The fee token's name as the venue wrote it; cut to ${MAX_TEXT_CHARS} characters.`),
  amount: z.string().describe("The fees in that token summed, exact; negative is a rebate."),
})

const fundingSchema = z.object({
  payments: z.number().int().describe("How many funding payments were read."),
  net: z.string().describe("The amounts summed, exact: negative means the account paid more than it received."),
  paid: z.string().describe("The negative amounts summed, exact: what the account paid. 0 when it paid none."),
  received: z.string().describe("The positive amounts summed, exact: what the account received. 0 when none."),
})

const liquidationsSchema = z.object({
  of_account: z.number().int().describe("Fills in which this account was the one liquidated."),
  of_others: z.number().int().describe("Fills in which it traded against another account's liquidation."),
  unknown: z.number().int().describe("Fills that carry a liquidation and do not say whose."),
})

const coverageSchema = z.object({
  read: z.number().int().describe("How many rows were read."),
  from: z
    .string()
    .nullable()
    .describe("The time of the first row read, ISO 8601 UTC with milliseconds; null for none."),
  to: z.string().nullable().describe("The time of the last row read; null for none."),
  complete: z
    .boolean()
    .describe(
      "True only when the read saw the window's end: the venue's last answer was too short to have been cut by a cap. False: rows after the last one read may exist and were not read (`not_read` says so).",
    ),
})

const marketSchema = z.object({
  coin: z
    .string()
    .describe(
      `The venue's name for the market (\`BTC\`, \`xyz:GOLD\`, \`@107\`); cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  kind: z.enum(["perp", "spot"]).describe("`spot` for a name written as a pair (`@N` or with a `/`), else `perp`."),
  fills: z.number().int().describe("How many fills were read. 0 for a market that has funding payments only."),
  buys: z.number().int().describe("How many of them bought."),
  sells: z.number().int().describe("How many sold."),
  taker_fills: z.number().int().describe("How many crossed the book (taker)."),
  maker_fills: z.number().int().describe("How many rested on the book (maker)."),
  volume: z.string().describe("The fills' notionals (price times size) summed, exact, in the market's quote token."),
  closed_pnl: z.string().describe("The closed PnL the fills realized, summed, exact."),
  fees: z
    .array(tokenAmountSchema)
    .describe(
      "The fills' fees summed for each fee token, A to Z by token, exact, sign kept: negative is a rebate. A builder's fee is already part of them.",
    ),
  builder_fees: z
    .array(tokenAmountSchema)
    .describe("The builder fees among them, summed the same way; empty when no fill carries one."),
  liquidations: liquidationsSchema.describe(
    "The fills that carry a liquidation, by whose it was: the fill's liquidated account is this address, another one, or not named. A fill against another account's liquidation is not a liquidation of this account.",
  ),
  funding: fundingSchema
    .nullable()
    .describe(
      "The funding the account itself paid and received on this perp, in the collateral token of its dex; zeros with `payments` 0 when none was read; null for a spot pair, which has no funding.",
    ),
  net: z
    .object({
      amount: z.string().describe("Closed PnL less fees plus funding, exact."),
      token: z.string().describe("The fee token the market's fees are in, which the amount is given in."),
    })
    .nullable()
    .describe(
      "Closed PnL less fees plus funding over the fills and payments read: realized only, open positions' unrealized PnL is not in it (method account has it). Given for a perp whose fees are all in one token, which it names; nothing is converted between tokens. Null otherwise, and `net_reason` says why.",
    ),
  net_reason: z.string().optional().describe("Present when `net` is null: why it could not be given."),
  first_fill: z
    .string()
    .nullable()
    .describe("The time of the first fill read, ISO 8601 UTC with milliseconds; null for none."),
  last_fill: z.string().nullable().describe("The time of the last fill read; null for none."),
})

/** The `review` result of `web3_hyperliquid_read`. */
export const reviewSchema = z.object({
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the account was read from."),
  address: z.string().describe("The address, in EIP-55 form."),
  window: z
    .object({ start: z.string(), end: z.string() })
    .describe(
      `What the review covers, ISO 8601 UTC with milliseconds, both ends inclusive: \`start\` (${REVIEW_LOOKBACK_DAYS} days before \`end\` by default) to \`end\` (now by default).`,
    ),
  coin: z.string().optional().describe("Present when the review was asked for one market: the venue's name for it."),
  coverage: z
    .object({
      fills: coverageSchema.describe(
        `The window's fills, read in at most ${REVIEW_FILLS_REQUESTS} requests (${REVIEW_FILLS_MAX} fills).`,
      ),
      payments: coverageSchema
        .nullable()
        .describe(
          `The window's funding payments, read in at most ${REVIEW_PAYMENTS_REQUESTS} requests (${REVIEW_PAYMENTS_MAX} payments). Null when the review is of a spot pair, which has no funding: none were asked for.`,
        ),
    })
    .describe("What was read, and whether each series was read to the window's end."),
  markets: z
    .array(marketSchema)
    .describe(
      `One entry for each coin seen in the fills or the payments, the largest volume first; a market with funding payments only comes last, by name. At most ${REVIEW_MARKETS_CAP}.`,
    ),
  markets_omitted: z.number().int().describe(`Markets beyond the ${REVIEW_MARKETS_CAP} listed; the totals count them.`),
  totals: z
    .object({
      fills: z.number().int().describe("How many fills were read."),
      markets: z.number().int().describe("How many markets were seen, the omitted ones included."),
      volume: z
        .string()
        .describe(
          "The markets' volumes summed as plain numbers, exact. Markets may be quoted in different tokens, so the figure is a magnitude, not an amount of one token.",
        ),
      closed_pnl: z
        .string()
        .describe("The markets' closed PnL summed as plain numbers, exact, with the same caveat as `volume`."),
      liquidations: liquidationsSchema.describe("The markets' liquidation counts added, by whose they were."),
      funding: fundingSchema
        .nullable()
        .describe(
          "The funding of every perp summed as plain numbers, exact, with the same caveat as `volume`: each dex's collateral token may differ. Null when the review is of a spot pair, which has no funding.",
        ),
      fees: z.array(tokenAmountSchema).describe("The fees of every market summed for each fee token, A to Z."),
      builder_fees: z.array(tokenAmountSchema).describe("The builder fees of every market summed the same way."),
    })
    .describe(
      "Over everything read, the markets beyond the cap included. There is no total net: tokens are not converted.",
    ),
  not_read: z
    .array(z.string())
    .describe(
      `What the review did not read, as sentences: a series that was cut by the review's budget, and always that the venue serves only an account's newest ${FILLS_KEPT} fills, so a window that reaches before them reads as if it had none, which a review cannot tell from no fills.`,
    ),
})

/** The `review` result as a value. */
export type ReviewResult = z.output<typeof reviewSchema>

/** One market of the result. */
export type ReviewMarket = z.output<typeof marketSchema>

/** The liquidation counts of a market or of the totals. */
export type ReviewLiquidations = z.output<typeof liquidationsSchema>

/** A funding sum of the result. */
export type ReviewFunding = z.output<typeof fundingSchema>
