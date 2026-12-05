import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { timeAnswer } from "./venue.time"

const pointSchema = z.tuple([timeAnswer, decimalAnswer])

const periodSchema = z.looseObject({
  accountValueHistory: z.array(pointSchema),
  pnlHistory: z.array(pointSchema),
  vlm: decimalAnswer,
})

/** One period's series of the account value and of the PnL, as `[time in milliseconds, figure]` points, and its volume. */
export type PeriodAnswer = z.output<typeof periodSchema>

/** `portfolio`: `[period, series]` pairs; a period is one the venue names (`day`, `allTime`, `perpWeek`, ...). */
export const portfolioAnswer = z.array(z.tuple([z.string(), periodSchema]))
