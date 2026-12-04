import { z } from "zod"
import { marketHeaderSchema } from "./read.header"
import { OLDER } from "./read.window"

/** What `candles` and `funding` name besides the market: the window, the page, where the next one is and what was not read. */
export const pagedSchema = marketHeaderSchema.extend({
  window: z
    .object({ start: z.string(), end: z.string() })
    .describe(
      "What this call was asked to cover in total, ISO 8601 UTC: from `start` to `end`. With a `cursor` it is the part of the window that is left, from the same start to the cursor's end.",
    ),
  page: z
    .object({ from: z.string(), to: z.string() })
    .nullable()
    .describe("The times of the first and the last row of the page; null when the page is empty."),
  next_cursor: z
    .string()
    .nullable()
    .describe(
      "Pass it as `cursor`, with the same arguments, to read the rows before this page, down to `start`; null when there is no next page. Reading a whole window is following it until it is null.",
    ),
  older: z
    .enum(OLDER)
    .describe(
      "Why there is a next page or not. `more`: next_cursor continues. `start`: the page has rows and reaches the window's start. `none`: the page is empty and so is everything older in the window, so the venue has no row there (the market was not listed yet, or traded nothing). `cut`: the same, but the window starts before the time the venue keeps candles from, so what it asked for may be gone; not_read says so. Candles: a page is one data request, or two when it hits a gap: a request with no candle in the page is asked once more over everything left in the window, so a gap in a thin market is jumped, never mistaken for the end.",
    ),
  not_read: z
    .array(z.string())
    .describe(
      "What the window asked for and no read can give, as plain sentences; empty when nothing was cut. A page is never presented as whole when it is not.",
    ),
})
