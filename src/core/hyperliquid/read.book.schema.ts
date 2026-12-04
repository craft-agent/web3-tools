import { z } from "zod"
import { marketHeaderSchema } from "./read.header"
import { BOOK_SIDE_CAP } from "./venue.book"

const figure = (text: string) => z.string().describe(`${text} A decimal as the venue wrote it.`)

const levelSchema = z.object({
  price: figure("The level's price."),
  size: figure("The size resting at the price, in the coin."),
  orders: z.number().int().describe("How many orders make up the level."),
})

const depthSchema = z
  .object({
    size: z.string().describe("The sizes of the levels shown, summed exactly, in the coin."),
    notional: z
      .string()
      .describe("The sum of price times size over the levels shown, exact to 2 decimals, in the quote token."),
  })
  .nullable()
  .describe("Over the levels shown; null when the side has none.")

const perSide = <T extends z.ZodType>(item: T, text: string) => z.object({ bids: item, asks: item }).describe(text)

/** The `book` result of `web3_hyperliquid_read`. */
export const bookSchema = marketHeaderSchema.extend({
  time: z.string().describe("When the venue took the book, ISO 8601 UTC to the second."),
  sig_figs: z
    .number()
    .int()
    .optional()
    .describe("The significant figures the price levels were merged to; absent for full precision."),
  bids: z.array(levelSchema).describe("The bid levels shown, best first, at most `levels` of them."),
  asks: z.array(levelSchema).describe("The ask levels shown, best first, at most `levels` of them."),
  levels_omitted: perSide(
    z.number().int(),
    "How many levels the venue gave beyond `levels`, for each side; they are left out.",
  ),
  venue_cap_reached: perSide(
    z.boolean(),
    `Whether the venue returned its ${BOOK_SIDE_CAP} levels for the side: it keeps no more in what it answers, so deeper levels exist that no read sees. \`sig_figs\` merges levels to reach deeper.`,
  ),
  best_bid: z.string().nullable().describe("The best bid price, as the venue wrote it; null when there are no bids."),
  best_ask: z.string().nullable().describe("The best ask price, as the venue wrote it; null when there are no asks."),
  mid: z.string().nullable().describe("The mean of the best bid and the best ask, exact; null when a side is empty."),
  spread: z
    .string()
    .nullable()
    .describe("The best ask less the best bid, exact; null when a side is empty. Negative or 0 in a crossed book."),
  spread_bps: z
    .string()
    .nullable()
    .describe("The spread over the mid, times 10000, to 2 decimals; null when a side is empty."),
  crossed: z
    .boolean()
    .describe("Whether the best bid is not below the best ask. The book is returned as the venue gave it."),
  depth: perSide(depthSchema, "The totals of the levels shown, for each side."),
})

/** The `book` result as a value. */
export type BookResult = z.output<typeof bookSchema>

/** One price level of the `book` result. */
export type BookLevelView = BookResult["bids"][number]
