import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { MAX_TEXT_CHARS } from "./text"

/** The longest cursor text read; one of ours is far shorter. */
const MAX_CURSOR_CHARS = 1024

/** The reads that page, which a cursor belongs to. */
export const PAGED_METHODS = ["candles", "funding"] as const

/**
 * What the next page needs and what it belongs to: the method, the network, the venue's own name for the coin and the
 * interval (null where the method has none), the window's start and the end of the next page, both in milliseconds.
 */
const cursorSchema = z
  .strictObject({
    method: z.enum(PAGED_METHODS),
    network: z.enum(HYPERLIQUID_NETWORK_KEYS),
    coin: z.string().min(1).max(MAX_TEXT_CHARS),
    interval: z.string().min(1).max(MAX_TEXT_CHARS).nullable(),
    start: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    end: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  })
  .refine((cursor) => cursor.start <= cursor.end)

/** A resume point of a paged read, as it is held before it is made opaque. */
export type PageCursor = z.output<typeof cursorSchema>

/** What a cursor must belong to besides its coin and its window: the method, the network and the interval of the call. */
export type CursorScope = Pick<PageCursor, "method" | "network" | "interval">

/** The refusal of a cursor used with something other than it was made for. */
export function cursorMismatch(what: string): ToolError {
  return new ToolError(
    "invalid_argument",
    `The \`cursor\` was made for another ${what}; pass \`next_cursor\` as given, with the same arguments, and leave \`end\` out.`,
  )
}

/** `cursor` as the opaque text a caller passes back: base64url of its JSON. */
export function encodeCursor(cursor: PageCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")
}

/**
 * The cursor `text` holds, for a read of `scope`. Text that is not a cursor this tool made is `invalid_argument`, and
 * so is one made for another method, network or interval. The coin and the window are checked where they are known.
 */
export function decodeCursor(text: string, scope: CursorScope): PageCursor {
  let value: unknown
  try {
    value = text.length <= MAX_CURSOR_CHARS ? JSON.parse(Buffer.from(text, "base64url").toString("utf8")) : null
  } catch {
    value = null
  }
  const parsed = cursorSchema.safeParse(value)
  if (!parsed.success) {
    throw new ToolError(
      "invalid_argument",
      "The `cursor` is not one this tool gave; pass `next_cursor` of the last result as it is.",
    )
  }
  const cursor = parsed.data
  if (cursor.method !== scope.method) throw cursorMismatch("method")
  if (cursor.network !== scope.network) throw cursorMismatch("network")
  if (cursor.interval !== scope.interval) throw cursorMismatch("interval")
  return cursor
}

/** Refuses a cursor that was made for another coin than the market the call resolved, by the venue's name for it. */
export function assertCursorCoin(cursor: PageCursor, coin: string): void {
  if (cursor.coin !== coin) throw cursorMismatch("coin")
}
