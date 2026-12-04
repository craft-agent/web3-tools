import { z } from "zod"
import { pagedSchema } from "./read.paging.schema"
import { INTERVALS } from "./read.candles.window"

/** The columns of a candle row, in order. */
export const CANDLE_COLUMNS = ["time", "open", "high", "low", "close", "volume", "trades"] as const

const rowSchema = z.tuple([z.string(), z.string(), z.string(), z.string(), z.string(), z.string(), z.number().int()])

const summarySchema = z
  .object({
    open: z.string().describe("The open of the first candle, as the venue wrote it."),
    close: z.string().describe("The close of the last candle, as the venue wrote it."),
    high: z.string().describe("The highest high, as the venue wrote it."),
    low: z.string().describe("The lowest low, as the venue wrote it."),
    volume: z.string().describe("The volumes summed exactly, in the coin."),
    trades: z.number().int().describe("The trade counts summed."),
    change_pct: z
      .string()
      .nullable()
      .describe("The last close against the first open, in percent, to 2 decimals; null when the first open is 0."),
  })
  .nullable()
  .describe("Over the rows of the page; null when the page is empty.")

/** The `candles` result of `web3_hyperliquid_read`. */
export const candlesSchema = pagedSchema.extend({
  interval: z.enum(INTERVALS).describe("The interval of every candle."),
  columns: z.array(z.enum(CANDLE_COLUMNS)).describe("What each value of a row is, in order."),
  rows: z
    .array(rowSchema)
    .describe(
      "The candles of the page, oldest first, as columns say: time is the ISO 8601 UTC time the candle opened, the figures are decimals as the venue wrote them (volume is in the coin) and trades is a number.",
    ),
  forming: z.boolean().describe("Whether the last row's candle had not closed at the read: its figures still move."),
  summary: summarySchema,
})

/** The `candles` result as a value. */
export type CandlesResult = z.output<typeof candlesSchema>
