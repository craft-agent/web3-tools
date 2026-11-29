import { z } from "zod"
import { ToolError } from "../errors"

/** A page key is kept to this many characters; Alchemy's are far shorter. */
const MAX_PAGE_KEY_CHARS = 1024

/** A page is never more than this many entries, so a resume point never skips more. */
const MAX_SKIP = 1000

/** A block number is at most this many digits. */
const MAX_BLOCK_DIGITS = 20

/** Where one direction of the index resumes: from a page key (`null`, the first page), after `n` entries of that page. */
const sideSchema = z.strictObject({
  k: z.string().max(MAX_PAGE_KEY_CHARS).nullable(),
  n: z.number().int().min(0).max(MAX_SKIP),
})

/** What a cursor holds: the index's two directions (`null` once one has no more), or the block a log scan resumes below. */
const cursorSchema = z.discriminatedUnion("s", [
  z.strictObject({ s: z.literal("alchemy"), out: sideSchema.nullable(), in: sideSchema.nullable() }),
  z.strictObject({ s: z.literal("logs"), to: z.string().regex(new RegExp(`^\\d{1,${MAX_BLOCK_DIGITS}}$`)) }),
])

/** A resume point of an `activity` read, as it is held before it is made opaque. */
export type ActivityCursor = z.output<typeof cursorSchema>

/** Where one direction of the index resumes. */
export type CursorSide = z.output<typeof sideSchema>

const BAD_CURSOR = "The `cursor` is not one this tool gave; pass `next_cursor` of the last result as it is."

/** `cursor` as the opaque text a caller passes back: base64url of its JSON. */
export function encodeCursor(cursor: ActivityCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")
}

/** The cursor `text` holds; text that is not one this tool made is `invalid_argument`. */
export function decodeCursor(text: string): ActivityCursor {
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"))
  } catch {
    throw new ToolError("invalid_argument", BAD_CURSOR)
  }
  const parsed = cursorSchema.safeParse(value)
  if (!parsed.success) throw new ToolError("invalid_argument", BAD_CURSOR)
  return parsed.data
}
