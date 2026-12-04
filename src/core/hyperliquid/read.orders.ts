import { ToolError } from "../errors"
import { parseEvmAddress } from "../evm/address"
import { ANSWER } from "./listing.shared"
import { findBuilderDex } from "./listing.perps"
import { ORDERS_DEFAULT_LIMIT, type OrdersResult } from "./read.orders.schema"
import { orderView, statusView } from "./read.orders.view"
import { capped } from "./read.sort"
import { cutText } from "./text"
import { perpDexsAnswer } from "./venue.dexs"
import {
  CLOID_PATTERN,
  HISTORICAL_ORDERS_CAP,
  historicalOrdersAnswer,
  openOrdersAnswer,
  orderStatusAnswer,
} from "./venue.orders"
import type { InfoRequest, Venue } from "./venue"

/** The arguments `orders` takes besides the network, as the tool checked their shapes. */
export type OrdersParams = { address: string; dex?: string; order?: string; history?: boolean; limit?: number }

/**
 * What `orders` answers when `orderStatus` is `unknownOid`. The venue drops ended orders after a while, so this never
 * says that the order did not exist.
 */
const NOT_FOUND_NOTE =
  "The venue knows no such order for this address now. It may be one it never had, one it no longer keeps (it drops ended orders after a while), or one that belongs to another account or was asked through an agent wallet's address."

const OWN_DEX_NOT_READ = "Builder dexs' open orders are not in this read; `dex` names one to read its open orders."

const BUILDER_DEX_NOT_READ =
  "The venue's own dex's open orders, which hold the spot orders too, and the other builder dexs' are not in this read; leave `dex` out for the own dex's."

/** Whether `text` is the digits of an order id, which must be a whole number JSON can carry exactly. */
function orderId(text: string): number | null {
  const oid = /^\d+$/.test(text) ? Number(text) : Number.NaN
  return Number.isSafeInteger(oid) ? oid : null
}

/** The `oid` of the order a call names: the digits of an order id as a number, or a client order id in lower case. */
function orderKey(order: string): number | string {
  const oid = orderId(order)
  if (oid !== null) return oid
  if (CLOID_PATTERN.test(order)) return order.toLowerCase()
  throw new ToolError(
    "invalid_argument",
    `\`order\` is the digits of an order id (at most ${Number.MAX_SAFE_INTEGER}) or \`0x\` and 32 hex digits of a client order id.`,
  )
}

/** Refuses, before any request, the arguments that name more than one of the three forms or a field the form lacks. */
function assertForm(params: OrdersParams): void {
  const { order, history, dex, limit } = params
  if (history === true && order !== undefined) {
    throw new ToolError("invalid_argument", "Read the `history` or one `order`, not both.")
  }
  if (history === true && dex !== undefined) {
    throw new ToolError(
      "invalid_argument",
      "The `history` takes no `dex`: it holds the orders of every dex the venue keeps.",
    )
  }
  if (order !== undefined && (dex !== undefined || limit !== undefined)) {
    throw new ToolError(
      "invalid_argument",
      `A read of one \`order\` takes no \`${dex !== undefined ? "dex" : "limit"}\`.`,
    )
  }
}

async function readOpen(venue: Venue, user: string, address: string, params: OrdersParams): Promise<OrdersResult> {
  const dex = params.dex
  const index =
    dex === undefined
      ? 0
      : findBuilderDex(venue, await venue.info({ type: "perpDexs" }, perpDexsAnswer, ANSWER.dexs), dex)
  const request: InfoRequest =
    dex === undefined ? { type: "frontendOpenOrders", user } : { type: "frontendOpenOrders", user, dex }
  const orders = await venue.info(request, openOrdersAnswer, ANSWER.openOrders)
  const { shown, omitted } = capped(orders, params.limit ?? ORDERS_DEFAULT_LIMIT)
  return {
    network: venue.network.key,
    address,
    view: "open",
    dex: { index, name: dex === undefined ? null : cutText(dex) },
    orders: shown.map(orderView),
    orders_omitted: omitted,
    dexs_not_read: dex === undefined ? OWN_DEX_NOT_READ : BUILDER_DEX_NOT_READ,
  }
}

async function readOne(venue: Venue, user: string, address: string, order: string): Promise<OrdersResult> {
  const key = orderKey(order)
  const answer = await venue.info({ type: "orderStatus", user, oid: key }, orderStatusAnswer, ANSWER.orderStatus)
  const head = { network: venue.network.key, address, view: "order" } as const
  if (answer.status === "unknownOid") return { ...head, found: false, note: NOT_FOUND_NOTE }
  const { order: found } = answer.order
  const isAsked = typeof key === "number" ? found.oid === key : found.cloid?.toLowerCase() === key
  if (!isAsked) throw venue.unexpected(ANSWER.orderStatus)
  const { status, status_time, ...shown } = statusView(answer.order)
  return { ...head, found: true, order: shown, status, status_time }
}

async function readHistory(venue: Venue, user: string, address: string, limit: number): Promise<OrdersResult> {
  const rows = await venue.info({ type: "historicalOrders", user }, historicalOrdersAnswer, ANSWER.history)
  const { shown, omitted } = capped(rows, limit)
  return {
    network: venue.network.key,
    address,
    view: "history",
    orders: shown.map(statusView),
    orders_omitted: omitted,
    venue_cap_reached: rows.length >= HISTORICAL_ORDERS_CAP,
  }
}

/**
 * An address's orders in one of three forms. Open (the default): `frontendOpenOrders` of the own dex, whose list holds
 * the spot orders too, or of the builder dex `dex` names (found in `perpDexs` first, so an unknown name is
 * `not_found`); at most `limit` ({@link ORDERS_DEFAULT_LIMIT} by default) in the venue's order, the rest counted, and the result says that the
 * other dexs' open orders are not in it. One `order`, the digits of an order id or a client order id (`0x` and 32
 * hex digits): its `orderStatus`, or `found: false` where the venue knows no such order for the address now: one it
 * never had, one it no longer keeps (it drops ended orders after a while), or one of another account or asked through
 * an agent wallet's address; an answer for another order is unexpected. The `history`: the rows of
 * `historicalOrders`, which are status events, one for each status an order went through (the same `oid` appears as
 * `canceled` and as `open`), so the rows are counted as events and the newest row of an `oid` is where it stands.
 * At most `limit` rows are given, in the order the venue gives them (newest status first), kept as given: nothing is
 * sorted, merged or deduplicated. The venue gives at most {@link HISTORICAL_ORDERS_CAP} rows and says so in
 * `venue_cap_reached`. The forms exclude each other. An address the venue has never seen reads as empty, not as an
 * error; the address is refused when its checksum is wrong, before any request.
 */
export async function readOrders(venue: Venue, params: OrdersParams): Promise<OrdersResult> {
  assertForm(params)
  const address = parseEvmAddress(params.address)
  const user = address.toLowerCase()
  if (params.order !== undefined) return readOne(venue, user, address, params.order)
  if (params.history === true) return readHistory(venue, user, address, params.limit ?? ORDERS_DEFAULT_LIMIT)
  return readOpen(venue, user, address, params)
}
