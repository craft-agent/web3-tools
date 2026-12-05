import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { timeAnswer } from "./venue.time"

/** The most rows `historicalOrders` answers: the newest this many, so older orders exist that no read sees. */
export const HISTORICAL_ORDERS_CAP = 2000

/** `0x` and 32 hex digits, the shape of a client order id. */
export const CLOID_PATTERN = /^0x[0-9a-fA-F]{32}$/

const orderFields = {
  coin: z.string().min(1),
  side: z.enum(["B", "A"]),
  limitPx: decimalAnswer,
  sz: decimalAnswer,
  origSz: decimalAnswer,
  oid: z.number().int().nonnegative(),
  timestamp: timeAnswer,
  orderType: z.string(),
  tif: z.string().nullish(),
  reduceOnly: z.boolean(),
  isTrigger: z.boolean(),
  triggerPx: decimalAnswer,
  triggerCondition: z.string(),
  isPositionTpsl: z.boolean(),
  cloid: z.string().regex(CLOID_PATTERN).nullish(),
}

const childOrderSchema = z.looseObject(orderFields)

const orderSchema = z.looseObject({ ...orderFields, children: z.array(childOrderSchema) })

/** One order as the venue shows it, with its child orders (a take-profit or a stop attached to it). */
export type OrderAnswer = z.output<typeof orderSchema>

/** One child order: an order without children of its own. */
export type ChildOrderAnswer = z.output<typeof childOrderSchema>

/** `frontendOpenOrders`: one dex's open orders; the own dex's list holds the spot orders too. */
export const openOrdersAnswer = z.array(orderSchema)

const orderRowSchema = z.looseObject({ order: orderSchema, status: z.string(), statusTimestamp: timeAnswer })

/** An order with one status it reached and the time of that status, as `historicalOrders` and `orderStatus` give it. */
export type OrderRowAnswer = z.output<typeof orderRowSchema>

/**
 * `historicalOrders`: the newest {@link HISTORICAL_ORDERS_CAP} rows, each an order with one status it reached; an
 * order that went through several statuses has a row for each.
 */
export const historicalOrdersAnswer = z.array(orderRowSchema)

/**
 * `orderStatus`: the order and its status, or `unknownOid` when the venue knows no such order for the address now: it
 * never had it, no longer keeps it (it drops ended orders after a while), or it belongs to another account.
 */
export const orderStatusAnswer = z.discriminatedUnion("status", [
  z.looseObject({ status: z.literal("order"), order: orderRowSchema }),
  z.looseObject({ status: z.literal("unknownOid") }),
])
