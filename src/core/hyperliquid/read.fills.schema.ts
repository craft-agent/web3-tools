import { z } from "zod"
import { forwardPageSchema } from "./read.history.schema"
import { MAX_TEXT_CHARS } from "./text"
import { FILLS_KEPT, FILLS_RESPONSE_CAP } from "./venue.fills"

/** The columns of a fill row, in order. */
export const FILL_COLUMNS = [
  "time",
  "coin",
  "side",
  "dir",
  "price",
  "size",
  "notional",
  "fee",
  "fee_token",
  "closed_pnl",
  "start_position",
  "taker",
  "oid",
  "tid",
  "cloid",
  "hash",
] as const

/** Whether the newest fills (no `start`) have older ones: `more`, `none`, or `unknown` when the venue's answer was at its cap. */
export const EARLIER = ["more", "none", "unknown"] as const

const rowSchema = z.tuple([
  z.string(),
  z.string(),
  z.enum(["buy", "sell"]),
  z.string(),
  z.string(),
  z.string(),
  z.string(),
  z.string(),
  z.string(),
  z.string(),
  z.string(),
  z.boolean(),
  z.number().int(),
  z.number().int(),
  z.string().nullable(),
  z.string(),
])

const tokenAmountSchema = z.object({
  token: z.string().describe(`The fee token's name as the venue wrote it; cut to ${MAX_TEXT_CHARS} characters.`),
  amount: z.string().describe("The sum of the page's fees in that token, exact; negative is a rebate."),
})

const extraSchema = z.object({
  row: z.number().int().describe("The index into `rows` of the fill these belong to."),
  builder_fee: z
    .string()
    .optional()
    .describe("The fee a builder took, in the fee token; already part of the fill's `fee`."),
  liquidation: z
    .object({
      mark: z.string().describe("The mark price of the liquidation, as the venue wrote it."),
      method: z
        .string()
        .describe(`The venue's word for how the liquidation was done; cut to ${MAX_TEXT_CHARS} characters.`),
      liquidated_user: z
        .string()
        .nullable()
        .describe(
          "The liquidated account, in EIP-55 form; null when the venue gave none. It may be another account than the address read: the fill can be one against that account's liquidation.",
        ),
    })
    .optional()
    .describe(
      "Present when the fill is part of a liquidation, of this account or of another one it traded against (`liquidated_user` says whose).",
    ),
  twap_id: z.number().int().optional().describe("Present when the fill belongs to a TWAP order: its id."),
})

const summarySchema = z
  .object({
    fills: z.number().int().describe("How many fills the page holds."),
    volume: z
      .string()
      .describe(
        "The sum of the page's notionals, exact. Notionals of markets quoted in different tokens are summed as plain numbers, so the figure is a magnitude, not an amount of one token.",
      ),
    closed_pnl: z.string().describe("The sum of the fills' closed PnL, exact."),
    fees: z
      .array(tokenAmountSchema)
      .describe("The fees summed for each fee token, A to Z by token, exact, negative kept."),
    builder_fees: z
      .array(tokenAmountSchema)
      .describe("The builder fees summed the same way (already part of `fees`); empty when no fill has one."),
    taker_fills: z.number().int().describe("How many fills crossed the book (taker)."),
    maker_fills: z.number().int().describe("How many fills rested on the book (maker)."),
    coins: z.number().int().describe("How many distinct coins the page's fills are of."),
  })
  .nullable()
  .describe("Over the rows of the page; null when the page is empty.")

/** The `fills` result of `web3_hyperliquid_read`. */
export const fillsSchema = forwardPageSchema.extend({
  window: forwardPageSchema.shape.window
    .nullable()
    .describe(
      "A window read: what this call was asked to cover, ISO 8601 UTC with milliseconds; with a `cursor` the same window. Null for the newest fills (no `start`).",
    ),
  newer: forwardPageSchema.shape.newer
    .nullable()
    .describe("A window read: whether there is a newer page (`more` or `end`). Null for the newest fills."),
  earlier: z
    .enum(EARLIER)
    .nullable()
    .describe(
      `The newest fills only: \`more\` when the venue's answer held more matching fills than \`limit\`, \`unknown\` when the answer was at the venue's cap of ${FILLS_RESPONSE_CAP} (older fills may exist beyond it), else \`none\`. Null for a window read. A window (\`start\`) reads further back.`,
    ),
  rows_scanned: z
    .number()
    .int()
    .optional()
    .describe("With a `coin` filter: how many of the venue's fills were looked through to find the page's."),
  note: z
    .string()
    .describe(
      `What the read cannot say: the venue serves only an account's newest ${FILLS_KEPT} fills, so a window that reaches before them reads as if it had none; where the first page of a window starts after \`start\` or is empty, it cannot tell no fills from fills beyond the ${FILLS_KEPT}.`,
    ),
  columns: z.array(z.enum(FILL_COLUMNS)).describe("What each value of a row is, in order."),
  rows: z
    .array(rowSchema)
    .describe(
      "The fills of the page, oldest first (the order is by time; fills in one millisecond keep the venue's order). `time` is ISO 8601 UTC with milliseconds; `side` buy or sell; `dir` the venue's word for what the fill did (`Open Long`, `Close Short`, `Buy`, ...); `price`, `size`, `fee`, `closed_pnl` and `start_position` decimals as the venue wrote them; `notional` is price times size, exact; `fee` negative is a rebate, in `fee_token`, and includes the builder fee; `closed_pnl` is the PnL the fill realized; `start_position` the signed position before it; `taker` true when the fill crossed the book; `oid` the order, `tid` the trade; `cloid` the client order id, null for none; `hash` the venue's. `coin` is the venue's name (`BTC`, `xyz:GOLD`, `@107`); " +
        `\`dir\`, \`fee_token\` and \`coin\` are cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  extras: z
    .array(extraSchema)
    .describe(
      "What the few fills that carry more have, by the index of their row: a builder fee, a liquidation, a TWAP.",
    ),
  summary: summarySchema,
})

/** The `fills` result as a value. */
export type FillsResult = z.output<typeof fillsSchema>

/** A fill row of the result. */
export type FillRow = FillsResult["rows"][number]
