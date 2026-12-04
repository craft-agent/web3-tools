import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { timeAnswer } from "./venue.time"

/** The most funding rows the venue answers a request with; it fills them from the start of the window. */
export const FUNDING_ROWS_CAP = 500

/** One hour's funding: the coin, the hourly rate and premium, and the time in milliseconds. */
const fundingRowSchema = z.looseObject({
  coin: z.string(),
  fundingRate: decimalAnswer,
  premium: decimalAnswer,
  time: timeAnswer,
})

/** `fundingHistory`: the rows of a window, oldest first. */
export const fundingAnswer = z.array(fundingRowSchema)

/** One row of `fundingHistory`. */
export type FundingRowAnswer = z.output<typeof fundingRowSchema>
