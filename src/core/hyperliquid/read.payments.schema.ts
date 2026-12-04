import { z } from "zod"
import { forwardPageSchema, SUMMARY_LIST_CAP } from "./read.history.schema"
import { MAX_TEXT_CHARS } from "./text"

/** The columns of a funding payment row, in order. */
export const PAYMENT_COLUMNS = ["time", "coin", "amount", "size", "rate", "samples"] as const

const rowSchema = z.tuple([z.string(), z.string(), z.string(), z.string(), z.string(), z.number().int().nullable()])

const summarySchema = z
  .object({
    payments: z.number().int().describe("How many payments the page holds."),
    net: z
      .string()
      .describe(
        "The amounts summed, exact: negative means the account paid more than it received. Amounts are in each dex's collateral token and are summed as plain numbers.",
      ),
    paid: z.string().describe("The negative amounts summed, exact: what the account paid. 0 when it paid none."),
    received: z.string().describe("The positive amounts summed, exact: what the account received. 0 when none."),
    by_coin: z
      .array(
        z.object({
          coin: z.string().describe(`The perp's name as the venue wrote it; cut to ${MAX_TEXT_CHARS} characters.`),
          net: z.string().describe("The coin's amounts summed, exact."),
          payments: z.number().int().describe("How many payments the coin has on the page."),
        }),
      )
      .describe(`The page's coins, the largest absolute net first, at most ${SUMMARY_LIST_CAP}.`),
    by_coin_omitted: z.number().int().describe(`Coins beyond the ${SUMMARY_LIST_CAP} listed.`),
  })
  .nullable()
  .describe("Over the rows of the page; null when the page is empty.")

/** The `payments` result of `web3_hyperliquid_read`. */
export const paymentsSchema = forwardPageSchema.extend({
  rows_scanned: z
    .number()
    .int()
    .optional()
    .describe("With a `coin` filter: how many of the venue's payments were looked through to find the page's."),
  columns: z.array(z.enum(PAYMENT_COLUMNS)).describe("What each value of a row is, in order."),
  rows: z
    .array(rowSchema)
    .describe(
      "The funding payments of the page, oldest first, as columns say: `time` is ISO 8601 UTC with milliseconds; `amount` the funding the account itself paid or received, as the venue wrote it with its sign (negative: the account paid; positive: it received), in the collateral token of the coin's dex (the venue names the field `usdc` for every dex; method dexs names a dex's collateral); `size` the signed position the funding was paid on; `rate` the funding rate applied; `samples` how many samples the venue averaged, null when it gives none.",
    ),
  summary: summarySchema,
})

/** The `payments` result as a value. */
export type PaymentsResult = z.output<typeof paymentsSchema>
