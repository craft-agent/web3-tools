import { z } from "zod"
import { ToolError } from "../errors"
import { isSignature } from "./read.transaction"

/** What Helius's `paginationToken` is made of (`slot:position`, as its documentation shows), kept to a short length. */
const PAGINATION_TOKEN_PATTERN = /^[\w:.-]{1,200}$/

/** Where each source resumes: Helius from its pagination token, the public endpoint from the last signature it listed. */
const cursorSchema = z.discriminatedUnion("s", [
  z.strictObject({ s: z.literal("helius"), t: z.string().regex(PAGINATION_TOKEN_PATTERN) }),
  z.strictObject({ s: z.literal("rpc"), b: z.string().refine(isSignature) }),
])

/** A resume point of an `activity` read, as it is held before it is made opaque. */
export type ActivityCursor = z.output<typeof cursorSchema>

/** Where a page of activity comes from. */
export type ActivitySource = ActivityCursor["s"]

const BAD_CURSOR = "The `cursor` is not one this tool gave; pass `next_cursor` of the last result as it is."

/** `cursor` as the opaque text a caller passes back: base64url of its JSON. */
export function encodeCursor(cursor: ActivityCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")
}

/**
 * The cursor `text` holds, for a read from `source`. Text that is not one this tool made is `invalid_argument`, and so
 * is one made by the other source: a position in Helius's history is none in the public node's, and the other way round.
 */
export function decodeCursor(text: string, source: ActivitySource): ActivityCursor {
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"))
  } catch {
    throw new ToolError("invalid_argument", BAD_CURSOR)
  }
  const parsed = cursorSchema.safeParse(value)
  if (!parsed.success) throw new ToolError("invalid_argument", BAD_CURSOR)
  if (parsed.data.s !== source) {
    throw new ToolError(
      "invalid_argument",
      `The \`cursor\` was made by the ${parsed.data.s} source, and this call reads from the ${source} source, which cannot resume from it; leave \`cursor\` out to start again.`,
    )
  }
  return parsed.data
}
