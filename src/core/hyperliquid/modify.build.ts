import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { resolveAccount } from "../signer/accounts"
import type { WriteSender } from "../write/types"
import { compareDecimals, formatExact, multiply, type Decimal } from "./decimal"
import { ANSWER } from "./listing.shared"
import { marketPath } from "./market.path"
import { MODIFY_LEDGER_KIND, type ModifyAction } from "./order.cloid"
import type { ModifyArgs } from "./modify.schema"
import {
  limitOrder,
  notionalOf,
  planPricesOf,
  priceOn,
  sizeOn,
  tifOfWire,
  type OrderTif,
  type PlanPrices,
} from "./order.figures"
import type { Side } from "./order.legs"
import { lockedPlan } from "./order.locked"
import { lookUpOrder } from "./order.lookup"
import { quoteTokenOf } from "./order.quote"
import { delistedRefusal, refusal } from "./order.refusal"
import { resolveListedMarket, type ResolvedMarket } from "./resolve"
import { cutText } from "./text"
import { decimalOf } from "./venue.decimal"
import type { Venue } from "./venue"
import type { OrderAnswer } from "./venue.orders"
import type { VenueEnv, VenuePlan } from "./write.driver"

/** The order a modify replaces, as the call named it: all by the venue's id or all by the client's, never both. */
export type ModifyTarget = { by: "oid"; id: number } | { by: "cloid"; id: string }

/** What an open order is, as the modify keeps it: its side, its time in force and whether it is reduce-only are the order's own. */
type HeldOrder = { oid: number; side: Side; tif: OrderTif; reduceOnly: boolean; price: Decimal; size: Decimal }

/** Everything a modify is, resolved once: the one action `describe`, `gate` and `execute` all mean, and the prices its market gave. */
export type ModifyPlan = {
  network: HyperliquidNetwork
  sender: WriteSender
  market: ResolvedMarket
  /** The path of the market a grant's `market` bound is measured as. */
  path: string
  /** The token the new order's notional is in: a spot pair's quote token, or the margin token of a perp's dex. */
  quote: string
  target: ModifyTarget
  /** The venue's id of the order it replaces, which it has now whichever way the call named it. */
  oid: number
  /** The side, time in force and reduce-only flag the new order takes from the old one. */
  side: Side
  tif: OrderTif
  reduceOnly: boolean
  size: string
  price: string
  /** Size times price, exact, in `quote`. */
  notional: string
  /** The prices the listing gave when the plan was built; they decide nothing the plan signs. */
  prices: PlanPrices
  /** The action to sign, without the new order's client order id. */
  action: ModifyAction
}

/** The order the call names: exactly one of `oid` and `cloid`, else `invalid_argument`. */
function targetOf({ oid, cloid }: ModifyArgs): ModifyTarget {
  if ((oid === undefined) === (cloid === undefined)) throw refusal("Give exactly one of `oid` and `cloid`.")
  return oid !== undefined ? { by: "oid", id: oid } : { by: "cloid", id: cloid as string }
}

/** How a refusal names the order: by the id the call gave. */
function named({ by, id }: ModifyTarget): string {
  return by === "oid" ? `order ${id}` : `client order ${id}`
}

/**
 * The open order the call names, read from the venue by the id given: it must exist, be open, be on this market and
 * be a plain limit order, whose side, time in force and reduce-only flag the new order keeps. A trigger order, a
 * take-profit or a stop-loss included, is refused: it is canceled and placed again. A spot order that claims to be
 * reduce-only is an answer the tool cannot trust.
 */
async function openOrderOf(
  venue: Venue,
  sender: WriteSender,
  market: ResolvedMarket,
  target: ModifyTarget,
): Promise<HeldOrder> {
  const found = await lookUpOrder(venue, sender.address, target.id)
  if (found === null) {
    throw new ToolError(
      "not_found",
      `${venue.network.name} knows no ${named(target)} of this wallet; it may be filled, canceled or never placed, so there is nothing to modify.`,
    )
  }
  const { order, status } = found
  if (status !== "open") {
    throw refusal(`The ${named(target)} is ${cutText(status)}, not open; only a resting order can be modified.`)
  }
  if (order.coin !== market.coin) {
    throw refusal(`The ${named(target)} is on ${cutText(order.coin)}, not on ${market.coin}; name the market it is on.`)
  }
  const tif = tifOfWire(order.tif)
  if (order.isTrigger || tif === undefined) {
    throw refusal(
      `The ${named(target)} is a trigger order, such as a take-profit or a stop-loss, not a plain limit order, which is all a modify takes; cancel it and place the order again.`,
    )
  }
  if (market.kind === "spot" && order.reduceOnly) throw venue.unexpected(ANSWER.orderStatus)
  return heldFrom(order, tif)
}

function heldFrom(order: OrderAnswer, tif: OrderTif): HeldOrder {
  return {
    oid: order.oid,
    side: order.side === "B" ? "buy" : "sell",
    tif,
    reduceOnly: order.reduceOnly,
    price: decimalOf(order.limitPx),
    size: decimalOf(order.sz),
  }
}

/** What a modify signs and records: the ledger row is the market's coin and the new size in units of 10^-`sz_decimals`. */
export function lockedModify(plan: ModifyPlan): VenuePlan {
  return lockedPlan(plan, MODIFY_LEDGER_KIND)
}

/**
 * The modify the arguments mean: exactly one id, then the sender (a wallet with no key here is refused before the
 * venue is asked anything), then the market, found in the venue's listing, a delisted perp, the steps of the new size
 * and price (each off-step value refused with the valid ones on either side), then the order read from the venue (see
 * `openOrderOf`; one that is not there is `not_found`), a new order that equals the old one, which would change
 * nothing, and a notional under 10 unless the order is reduce-only. Whatever fails after the order was read is the
 * order or the market that moved when the call is made again under the ledger's lock.
 */
export async function buildModify(args: ModifyArgs, { venue, runtime, stateDir }: VenueEnv): Promise<ModifyPlan> {
  const target = targetOf(args)
  const sender = await resolveAccount(args.account, "evm", runtime, stateDir)
  const listed = await resolveListedMarket(venue, args.coin, args.dex)
  const { market } = listed
  if (market.kind === "perp" && market.delisted) {
    throw delistedRefusal(market.coin, venue.network.name)
  }
  const size = sizeOn(args.size, market)
  const price = priceOn("price", args.price, market)
  const held = await openOrderOf(venue, sender, market, target)
  if (compareDecimals(size, held.size) === 0 && compareDecimals(price, held.price) === 0) {
    throw refusal(
      `The ${named(target)} already rests at ${formatExact(price)} for ${formatExact(size)}; a modify to the same price and size would change nothing.`,
    )
  }
  const quote = await quoteTokenOf(venue, listed)
  const notional = held.reduceOnly ? multiply(size, price) : notionalOf(size, price, quote)
  const { side, tif, reduceOnly } = held
  const figures = { size: formatExact(size), price: formatExact(price) }
  return {
    network: venue.network,
    sender,
    market,
    path: marketPath(venue.network.key, market),
    quote,
    target,
    oid: held.oid,
    side,
    tif,
    reduceOnly,
    ...figures,
    notional: formatExact(notional),
    prices: planPricesOf(listed.prices),
    action: {
      type: "batchModify",
      modifies: [{ oid: target.id, order: limitOrder(market.asset, side === "buy", { ...figures, tif }, reduceOnly) }],
    },
  }
}
