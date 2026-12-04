import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { MAX_TEXT_CHARS } from "./text"

/** The longest cursor text read; one of ours is far shorter. */
const MAX_CURSOR_CHARS = 1024

/** The reads that page backward through a market's series, which a cursor belongs to. */
export const PAGED_METHODS = ["candles", "funding"] as const

/** The reads that page forward through an account's history, which a history cursor belongs to. */
export const HISTORY_METHODS = ["fills", "payments", "ledger"] as const

const KNOWN_METHODS: readonly string[] = [...PAGED_METHODS, ...HISTORY_METHODS]

/** A whole number a cursor holds: a time in milliseconds or a count of rows. */
const wholeNumber = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

/** A coin's or an interval's name as the venue gives it. */
const venueName = z.string().min(1).max(MAX_TEXT_CHARS)

/**
 * What the next page needs and what it belongs to: the method, the network, the venue's own name for the coin and the
 * interval (null where the method has none), the window's start and the end of the next page, both in milliseconds.
 */
const cursorSchema = z
  .strictObject({
    method: z.enum(PAGED_METHODS),
    network: z.enum(HYPERLIQUID_NETWORK_KEYS),
    coin: venueName,
    interval: venueName.nullable(),
    start: wholeNumber,
    end: wholeNumber,
  })
  .refine((cursor) => cursor.start <= cursor.end)

/** A resume point of a paged read, as it is held before it is made opaque. */
export type PageCursor = z.output<typeof cursorSchema>

/**
 * What the next forward page needs and what it belongs to: the method, the network, the address in lower case, the
 * venue's own name for the coin filter (null for none) and whether fills are aggregated, the window (both ends in
 * milliseconds), and where to read on: the time `from` to ask from, inclusive, and how many rows at exactly that time
 * the venue's answer already gave to earlier pages (`skip`), so a page may end inside a millisecond.
 */
const historyCursorSchema = z
  .strictObject({
    method: z.enum(HISTORY_METHODS),
    network: z.enum(HYPERLIQUID_NETWORK_KEYS),
    address: z.string().regex(/^0x[0-9a-f]{40}$/),
    coin: venueName.nullable(),
    aggregate: z.boolean(),
    start: wholeNumber,
    end: wholeNumber,
    from: wholeNumber,
    skip: wholeNumber,
  })
  .refine((cursor) => cursor.start <= cursor.from && cursor.from <= cursor.end)

/** A resume point of a forward read of an account's history, as it is held before it is made opaque. */
export type HistoryCursor = z.output<typeof historyCursorSchema>

/** What a history cursor must belong to besides its filters and its window: the method, the network and the address. */
export type HistoryScope = Pick<HistoryCursor, "method" | "network" | "address">

/** What a history cursor must belong to besides its scope: the coin filter and whether fills are aggregated. */
export type HistoryFilters = Pick<HistoryCursor, "coin" | "aggregate">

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
export function encodeCursor(cursor: PageCursor | HistoryCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")
}

/** The JSON `text` holds, or `null` when it is no cursor text. */
function cursorValue(text: string): unknown {
  try {
    return text.length <= MAX_CURSOR_CHARS ? JSON.parse(Buffer.from(text, "base64url").toString("utf8")) : null
  } catch {
    return null
  }
}

function notOurs(): ToolError {
  return new ToolError(
    "invalid_argument",
    "The `cursor` is not one this tool gave; pass `next_cursor` of the last result as it is.",
  )
}

/** Refuses a cursor of one of the paged reads made for another method, before its shape is read as this method's. */
function assertMethod(value: unknown, method: string): void {
  const made = typeof value === "object" && value !== null && "method" in value ? value.method : undefined
  if (typeof made === "string" && made !== method && KNOWN_METHODS.includes(made)) throw cursorMismatch("method")
}

/**
 * The cursor of `schema` that `text` holds, once it is known to be made for the method and the network of `scope`:
 * text that is no cursor of this tool is `invalid_argument`, and so is one made for another method or network.
 */
function parseCursor<S extends z.ZodType<{ method: string; network: string }>>(
  schema: S,
  text: string,
  scope: { method: string; network: string },
): z.output<S> {
  const value = cursorValue(text)
  assertMethod(value, scope.method)
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw notOurs()
  const cursor = parsed.data
  if (cursor.method !== scope.method) throw cursorMismatch("method")
  if (cursor.network !== scope.network) throw cursorMismatch("network")
  return cursor
}

/**
 * The cursor `text` holds, for a read of `scope`. Text that is not a cursor this tool made is `invalid_argument`, and
 * so is one made for another method, network or interval. The coin and the window are checked where they are known.
 */
export function decodeCursor(text: string, scope: CursorScope): PageCursor {
  const cursor = parseCursor(cursorSchema, text, scope)
  if (cursor.interval !== scope.interval) throw cursorMismatch("interval")
  return cursor
}

/**
 * The history cursor `text` holds, for a read of `scope`. Text that is not a cursor this tool made is
 * `invalid_argument`, and so is one made for another method, network or address. The filters and the window are
 * checked where they are known.
 */
export function decodeHistoryCursor(text: string, scope: HistoryScope): HistoryCursor {
  const cursor = parseCursor(historyCursorSchema, text, scope)
  if (cursor.address !== scope.address) throw cursorMismatch("address")
  return cursor
}

/** Refuses a history cursor that was made for another coin filter, or another `aggregate` setting, than the call's. */
export function assertHistoryFilters(cursor: HistoryCursor, filters: HistoryFilters): void {
  if (cursor.coin !== filters.coin) throw cursorMismatch("coin")
  if (cursor.aggregate !== filters.aggregate) throw cursorMismatch("`aggregate` setting")
}

/** Refuses a cursor that was made for another coin than the market the call resolved, by the venue's name for it. */
export function assertCursorCoin(cursor: PageCursor, coin: string): void {
  if (cursor.coin !== coin) throw cursorMismatch("coin")
}
