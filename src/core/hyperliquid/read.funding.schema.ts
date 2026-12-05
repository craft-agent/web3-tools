import { z } from "zod"
import { pagedSchema } from "./read.paging.schema"

/** The columns of a funding row, in order. */
export const FUNDING_COLUMNS = ["time", "rate", "premium"] as const

const rowSchema = z.tuple([z.string(), z.string(), z.string()])

const summarySchema = z
  .object({
    hours: z.number().int().describe("How many hourly rows the page holds."),
    mean_rate: z.string().describe("The mean of the hourly rates, exact to 10 decimals."),
    mean_apr_pct: z
      .string()
      .describe(
        "What the page's hours averaged, annualized: the mean rate times 24, 365 and 100, in percent to 2 decimals. It is not a forecast: funding changes every hour.",
      ),
    positive_share_pct: z.string().describe("The share of the hours whose rate is above 0, in percent to 2 decimals."),
    latest: z
      .object({
        time: z.string().describe("The time of the page's last row, ISO 8601 UTC."),
        rate: z.string().describe("Its hourly rate, as the venue wrote it."),
      })
      .describe("The page's last row."),
    sum_rate: z
      .string()
      .describe(
        "The rates summed exactly: what one unit of notional held long over the page paid, positive paid by longs and received by shorts.",
      ),
  })
  .nullable()
  .describe("Over the rows of the page; null when the page is empty.")

/** The `funding` result of `web3_hyperliquid_read`. */
export const fundingSchema = pagedSchema.extend({
  columns: z.array(z.enum(FUNDING_COLUMNS)).describe("What each value of a row is, in order."),
  rows: z
    .array(rowSchema)
    .describe(
      "The hourly rows of the page, oldest first, as columns say: time is the ISO 8601 UTC time of the funding, rate the hourly funding rate and premium the premium, both decimals as the venue wrote them.",
    ),
  summary: summarySchema,
})

/** The `funding` result as a value. */
export type FundingResult = z.output<typeof fundingSchema>
