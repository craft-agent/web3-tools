import { z } from "zod"

/** The latest time a date can hold, in milliseconds; a time past it cannot be written as a date, so it is no time. */
const MAX_DATE_MS = 8_640_000_000_000_000

/** A time of the venue: whole milliseconds since the epoch, within what a date holds. */
export const timeAnswer = z.number().int().nonnegative().max(MAX_DATE_MS)
