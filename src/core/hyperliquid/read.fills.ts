import { ToolError, type JsonValue } from "../errors"
import { parseEvmAddress } from "../evm/address"
import { assertHistoryFilters, decodeHistoryCursor, type HistoryCursor } from "./cursor"
import { ANSWER } from "./listing.shared"
import { FILL_COLUMNS, type FillsResult } from "./read.fills.schema"
import { extrasOf, fillRow, summaryOf } from "./read.fills.view"
import { historyFields, historyWindow, pageOf, readForward, type HistoryBelongs } from "./read.history"
import { DAY_MS, PAGE_DEFAULT_LIMIT, type Bounds } from "./read.window"
import { resolveMarket } from "./resolve"
import { FILLS_KEPT, FILLS_RESPONSE_CAP, fillsAnswer, type FillAnswer } from "./venue.fills"
import type { InfoRequest, Venue } from "./venue"

/** The arguments `fills` takes besides the network, as the tool checked their shapes. */
export type FillsParams = {
  address: string
  coin?: string
  dex?: string
  start?: string
  end?: string
  limit?: number
  aggregate?: boolean
  cursor?: string
}

/** Said on every result: the venue serves a bounded history, so an old window reads as an empty one. */
export const KEPT_NOTE = `The venue serves only an account's newest ${FILLS_KEPT} fills, so a window that reaches before them reads as if it had none.`

const NEWEST_NOTE = "These are the account's newest fills; `start` reads a window further back."

/** Said on the first page of a window whose first fill is after `start`: the venue's answer is the same whatever the reason. */
const GAP_NOTE = `Between \`start\` and the first fill here the venue gave nothing: either the account had no fills then, or they are older than the newest ${FILLS_KEPT} the venue serves. This read cannot tell which.`

/** Said on the first page of a window for which the venue gave no fills at all. */
const EMPTY_NOTE = `The venue gave no fills for this window: either the account had none then, or they are older than the newest ${FILLS_KEPT} the venue serves. This read cannot tell which.`

/** What the first page of a window says about its start: nothing when the venue's first fill is at `start`, else a note. */
function gapNote(earliest: number | null, start: number): string | null {
  if (earliest === null) return EMPTY_NOTE
  return earliest > start ? GAP_NOTE : null
}

const END_NEEDS_START = "`end` needs `start`: it is the end of a window, and fills without `start` are the newest ones."

/** The network and the address a result names. */
type Head = Pick<FillsResult, "network" | "address">

/** What a result is made of: its head, the page's `fills` and the fields that tell where the page stands. */
type Built = {
  head: Head
  window: FillsResult["window"]
  newer: FillsResult["newer"]
  nextCursor: string | null
  earlier: FillsResult["earlier"]
  scanned: number | null
  note: string
  fills: FillAnswer[]
}

function resultOf(built: Built): FillsResult {
  const { fills, scanned } = built
  return {
    ...built.head,
    window: built.window,
    page: pageOf(fills),
    next_cursor: built.nextCursor,
    newer: built.newer,
    earlier: built.earlier,
    ...(scanned === null ? {} : { rows_scanned: scanned }),
    note: built.note,
    columns: [...FILL_COLUMNS],
    rows: fills.map(fillRow),
    extras: extrasOf(fills),
    summary: summaryOf(fills),
  }
}

/** The request for fills: the newest ones, or those of the window from `bounds`; `aggregateByTime` only when asked for. */
export function requestOf(user: string, aggregate: boolean, bounds: Bounds | null): InfoRequest {
  const merge: Record<string, JsonValue> = aggregate ? { aggregateByTime: true } : {}
  return bounds === null
    ? { type: "userFills", user, ...merge }
    : { type: "userFillsByTime", user, startTime: bounds.from, endTime: bounds.to, ...merge }
}

/** The newest fills: one `userFills` request, whose answer is newest first and at most the venue's cap. */
async function readNewest(
  venue: Venue,
  user: string,
  head: Head,
  options: { aggregate: boolean; limit: number; coin: string | null },
): Promise<FillsResult> {
  const answer = await venue.info(requestOf(user, options.aggregate, null), fillsAnswer, ANSWER.fills)
  if (!answer.every((fill, index) => index === 0 || fill.time <= answer[index - 1]!.time)) {
    throw venue.unexpected(ANSWER.fills)
  }
  const matching = options.coin === null ? answer : answer.filter((fill) => fill.coin === options.coin)
  const earlier = matching.length > options.limit ? "more" : answer.length >= FILLS_RESPONSE_CAP ? "unknown" : "none"
  return resultOf({
    head,
    window: null,
    newer: null,
    nextCursor: null,
    earlier,
    scanned: options.coin === null ? null : answer.length,
    note: `${KEPT_NOTE} ${NEWEST_NOTE}`,
    fills: matching.slice(0, options.limit).reverse(),
  })
}

/** A window of fills, paged forward: one `userFillsByTime` request a page. */
async function readWindow(
  venue: Venue,
  user: string,
  head: Head,
  options: {
    aggregate: boolean
    limit: number
    coin: string | null
    window: { start: number; end: number }
    cursor: HistoryCursor | null
    belongs: HistoryBelongs
  },
): Promise<FillsResult> {
  const { coin, window, cursor } = options
  const page = await readForward<FillAnswer>({
    venue,
    what: ANSWER.fills,
    window,
    cursor,
    limit: options.limit,
    belongs: options.belongs,
    fetch: (bounds) => venue.info(requestOf(user, options.aggregate, bounds), fillsAnswer, ANSWER.fills),
    keep: coin === null ? undefined : (fill) => fill.coin === coin,
  })
  const gap = cursor === null ? gapNote(page.earliest, window.start) : null
  const fields = historyFields(window, page.rows, page.nextCursor)
  return resultOf({
    head,
    window: fields.window,
    newer: fields.newer,
    nextCursor: page.nextCursor,
    earlier: null,
    scanned: coin === null ? null : page.scanned,
    note: gap === null ? KEPT_NOTE : `${KEPT_NOTE} ${gap}`,
    fills: page.rows,
  })
}

/**
 * An account's fills, of every dex and of spot, in two forms. Without `start`: the newest, from one `userFills`
 * request, the newest `limit` (100 by default, after the `coin` filter) oldest first, with `earlier` saying whether older
 * ones exist (`more`, `none`, or `unknown` when the venue's answer was at its cap). With `start` (or a `cursor`): a
 * window, paged forward and oldest first from `start` to `end` (now by default), one `userFillsByTime` request a page,
 * `next_cursor` continuing toward the window's end ({@link readForward}). `coin` (a perp or a spot pair, resolved before
 * the venue is asked; `dex` only as part of naming it) keeps the fills of that market, and `aggregate` asks the venue to
 * merge the partial fills of one crossing order. Every result says that the venue serves only an account's newest
 * {@link FILLS_KEPT} fills, and the first page of a window whose first fill is later than `start` (or that is empty)
 * says it cannot tell no fills from fills beyond them. `end` without `start` is `invalid_argument`. An address the
 * venue has never seen reads as empty.
 */
export async function readFills(venue: Venue, params: FillsParams): Promise<FillsResult> {
  const network = venue.network.key
  const address = parseEvmAddress(params.address)
  const user = address.toLowerCase()
  const aggregate = params.aggregate === true
  const windowed = params.start !== undefined || params.cursor !== undefined
  if (params.end !== undefined && !windowed) throw new ToolError("invalid_argument", END_NEEDS_START)
  if (params.dex !== undefined && params.coin === undefined) {
    throw new ToolError(
      "invalid_argument",
      "`dex` only names a `coin`; leave it out to read the fills of every market.",
    )
  }
  const cursor =
    params.cursor === undefined ? null : decodeHistoryCursor(params.cursor, { method: "fills", network, address: user })
  const window = windowed ? historyWindow(params, cursor, DAY_MS, venue.now()) : null
  const market = params.coin === undefined ? null : await resolveMarket(venue, params.coin, params.dex)
  const coin = market?.coin ?? null
  if (cursor) assertHistoryFilters(cursor, { coin, aggregate })
  const head = { network, address }
  const limit = params.limit ?? PAGE_DEFAULT_LIMIT
  if (window === null) return readNewest(venue, user, head, { aggregate, limit, coin })
  const belongs: HistoryBelongs = { method: "fills", network, address: user, coin, aggregate }
  return readWindow(venue, user, head, { aggregate, limit, coin, window, cursor, belongs })
}
