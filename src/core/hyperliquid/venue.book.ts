import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { timeAnswer } from "./venue.time"

/** The most levels the venue gives a side of a book; a side that has this many may go deeper than any read sees. */
export const BOOK_SIDE_CAP = 20

/** One price level: its price, its size in the coin and how many orders make it up. */
const bookLevelSchema = z.looseObject({
  px: decimalAnswer,
  sz: decimalAnswer,
  n: z.number().int().nonnegative(),
})

/** `l2Book`: the coin the book is of, the time it was taken in milliseconds, and the bids and the asks, best first. */
export const bookAnswer = z.looseObject({
  coin: z.string(),
  time: timeAnswer,
  levels: z.tuple([z.array(bookLevelSchema), z.array(bookLevelSchema)]),
})

/** One price level of `l2Book`. */
export type BookLevelAnswer = z.output<typeof bookLevelSchema>
