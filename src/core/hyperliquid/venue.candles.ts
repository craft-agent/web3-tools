import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { timeAnswer } from "./venue.time"

/** One candle: when it opened and closed in milliseconds, its coin and interval, its figures and its trade count. */
const candleSchema = z.looseObject({
  t: timeAnswer,
  T: timeAnswer,
  s: z.string(),
  i: z.string(),
  o: decimalAnswer,
  c: decimalAnswer,
  h: decimalAnswer,
  l: decimalAnswer,
  v: decimalAnswer,
  n: z.number().int().nonnegative(),
})

/** `candleSnapshot`: the candles of a window, oldest first. */
export const candlesAnswer = z.array(candleSchema)

/** One candle of `candleSnapshot`. */
export type CandleAnswer = z.output<typeof candleSchema>
