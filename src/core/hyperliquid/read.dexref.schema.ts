import { z } from "zod"
import { MAX_TEXT_CHARS } from "./text"

/** A dex as `account` and `orders` name it in a result: its place in the venue's list and its name. */
export const dexRefSchema = z.object({
  index: z.number().int().describe("The dex's place in the venue's list; 0 for the own dex."),
  name: z.string().nullable().describe(`The dex's name; null for the own dex. Cut to ${MAX_TEXT_CHARS} characters.`),
})
