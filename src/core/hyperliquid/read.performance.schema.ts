import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { MAX_TEXT_CHARS } from "./text"

/** The periods `performance` names, and each as the venue names it: the `perp_*` ones cover perps only. */
export const PERIOD_NAMES = {
  day: "day",
  week: "week",
  month: "month",
  all_time: "allTime",
  perp_day: "perpDay",
  perp_week: "perpWeek",
  perp_month: "perpMonth",
  perp_all_time: "perpAllTime",
} as const

/** The periods a call may ask for, by the name the result gives them. */
export const PERIODS = Object.keys(PERIOD_NAMES) as [keyof typeof PERIOD_NAMES, ...(keyof typeof PERIOD_NAMES)[]]

/** One of the {@link PERIODS}. */
export type Period = (typeof PERIODS)[number]

/** The most history rows a result lists: the newest. */
export const HISTORY_ROWS_CAP = 200

/** The columns of a history row, in order. */
export const HISTORY_COLUMNS = ["time", "account_value", "pnl"] as const

const nullableFigure = z.string().nullable()

const periodSchema = z.object({
  period: z
    .string()
    .describe(
      `The period: one of day, week, month, all_time, perp_day, perp_week, perp_month, perp_all_time, or the venue's own word for one this read does not know, as it wrote it (cut to ${MAX_TEXT_CHARS} characters).`,
    ),
  perp_only: z
    .boolean()
    .nullable()
    .describe("Whether the period covers perps only (the `perp_*` ones); null for a period this read does not know."),
  read: z
    .boolean()
    .describe(
      "Whether the venue returned the period. False: nothing is known of it, and its figures are null, not zero.",
    ),
  volume: z
    .string()
    .nullable()
    .describe("The venue's trading volume over the period, as it wrote it; null when not read."),
  points: z
    .number()
    .int()
    .nullable()
    .describe("How many times the venue sampled the account value over the period; null when not read."),
  from: z
    .string()
    .nullable()
    .describe("The time of the first point, ISO 8601 UTC with milliseconds; null with no points."),
  to: z.string().nullable().describe("The time of the last point; null with no points."),
  account_value: z
    .object({
      first: nullableFigure.describe("The first point's account value, as the venue wrote it."),
      last: nullableFigure.describe("The last point's."),
      min: nullableFigure.describe("The lowest of the points."),
      max: nullableFigure.describe("The highest of the points."),
    })
    .nullable()
    .describe(
      "The account value over the period; the figures are null with no points, the whole is null when not read.",
    ),
  pnl: z
    .object({
      first: nullableFigure.describe("The first point's PnL, as the venue wrote it."),
      last: nullableFigure.describe("The last point's."),
      change: nullableFigure.describe("The last minus the first, exact."),
    })
    .nullable()
    .describe("The PnL over the period; the figures are null with no points, the whole is null when not read."),
})

const historySchema = z
  .object({
    columns: z.array(z.enum(HISTORY_COLUMNS)).describe("What each value of a row is, in order."),
    rows: z
      .array(z.tuple([z.string(), z.string(), z.string()]))
      .describe(
        `The period's points, oldest first, the newest ${HISTORY_ROWS_CAP} at most: ISO 8601 UTC time with milliseconds, the account value and the PnL, both as the venue wrote them. The two series are joined by time.`,
      ),
    history_omitted: z.number().int().describe("Older points beyond the rows listed."),
  })
  .nullable()
  .describe("With `period` and a period the venue returned: its points; otherwise null.")

/** The `performance` result of `web3_hyperliquid_read`. */
export const performanceSchema = z.object({
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the account was read from."),
  address: z.string().describe("The address, in EIP-55 form."),
  periods: z
    .array(periodSchema)
    .describe(
      "Every period's summary, in the order day, week, month, all_time, then the perp ones, then any the venue added; with `period`, that one alone. These are the venue's own figures at the times it sampled, not a statement: a unified account's account value is its whole balance.",
    ),
  history: historySchema,
})

/** The `performance` result as a value. */
export type PerformanceResult = z.output<typeof performanceSchema>

/** One period's summary of the result. */
export type PeriodSummary = z.output<typeof periodSchema>
