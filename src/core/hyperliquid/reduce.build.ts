import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { resolveAccount } from "../signer/accounts"
import type { WriteSender } from "../write/types"
import { absolute, compareDecimals, formatExact, type Decimal } from "./decimal"
import { effectOf } from "./effect"
import { marketPath } from "./market.path"
import { REDUCE_LEDGER_KIND, type OrderAction } from "./order.cloid"
import { limitOrder, planPricesOf, priceOn, sizeOn, triggersOf, type OrderTif, type PlanPrices } from "./order.figures"
import { legPlansOf, triggerOrder, type OrderLegPlan, type Side } from "./order.legs"
import { lockedPlan } from "./order.locked"
import { delistedRefusal, refusal } from "./order.refusal"
import { readPerpState } from "./read.account.perps"
import type { ReduceArgs, ReduceKind } from "./reduce.schema"
import { resolveListedMarket, type ResolvedPerp } from "./resolve"
import { decimalOf } from "./venue.decimal"
import type { Venue } from "./venue"
import type { VenueEnv, VenuePlan } from "./write.driver"

/** The position a reduce is made against: which way it points and its size, as the venue holds it. */
export type HeldPosition = { direction: "long" | "short"; size: string }

/** Everything a reduce is, resolved once: the one action `describe`, `gate` and `execute` all mean, the position it was checked against and the prices its market gave. */
export type ReducePlan = {
  network: HyperliquidNetwork
  sender: WriteSender
  market: ResolvedPerp
  /** The path of the market a grant's `market` bound is measured as. */
  path: string
  kind: ReduceKind
  side: Side
  /** How a `close` or a `limit` reduce rests or fills; `null` for `tpsl`, whose legs fill at the market. */
  tif: OrderTif | null
  size: string
  /** The worst price of a `close` or the limit price of a `limit` reduce; `null` for `tpsl`. */
  price: string | null
  /** The legs of a `tpsl` reduce, take-profit first; none for the others. */
  legs: OrderLegPlan[]
  position: HeldPosition
  /** The prices the listing gave when the plan was built; they decide nothing the plan signs and are checked by `checkReducePrices`. */
  prices: PlanPrices
  /** The action to sign, without client order ids. */
  action: OrderAction
}

const TIF_ONLY_WITH_LIMIT = "`tif` is for a `limit` reduce"

/** The refusals of an argument that does not go with the kind: what each kind takes and what it must leave out. */
function checkKindArguments({ kind, price, tif, tp, sl }: ReduceArgs): void {
  if (kind === "tpsl") {
    if (price !== undefined) {
      throw refusal("`price` is not for `tpsl`: each leg is priced from its trigger, so leave `price` out.")
    }
    if (tif !== undefined) {
      throw refusal(
        `${TIF_ONLY_WITH_LIMIT}; the legs of \`tpsl\` fill at the market once triggered, so leave \`tif\` out.`,
      )
    }
    if (tp === undefined && sl === undefined) throw refusal("`tpsl` needs a `tp`, an `sl`, or both.")
    return
  }
  if (tp !== undefined || sl !== undefined) {
    throw refusal(
      `\`tp\` and \`sl\` are for \`tpsl\`; a ${kind === "close" ? "`close`" : "`limit`"} reduce takes a \`price\`.`,
    )
  }
  if (price === undefined) {
    throw refusal(
      kind === "close"
        ? "A `close` needs a `price`, the worst price it may fill at."
        : "A `limit` reduce needs a `price`, its limit price.",
    )
  }
  if (kind === "close" && tif !== undefined) {
    throw refusal(`${TIF_ONLY_WITH_LIMIT}; a close is an immediate-or-cancel order, so leave \`tif\` out.`)
  }
}

/** The position the sender holds in `market`, as the venue lists it now; none is refused, since there is nothing to reduce. */
async function positionIn(venue: Venue, sender: WriteSender, market: ResolvedPerp): Promise<HeldPosition> {
  const state = await readPerpState(venue, sender.address.toLowerCase(), market.dex.name)
  const held = state.assetPositions.find(({ position }) => position.coin === market.coin)
  if (!held) {
    throw refusal(
      `${sender.address} holds no position in ${market.coin} on ${venue.network.name}, so there is nothing to reduce.`,
    )
  }
  const signed = decimalOf(held.position.szi)
  return { direction: signed.units < 0n ? "short" : "long", size: formatExact(absolute(signed)) }
}

/**
 * Refuses a reduce that does not fit the position: a side that would add to it (naming the side that reduces it), a
 * size above it and, for a `tpsl`, a size that is not the whole of it (naming the size held).
 */
function checkAgainst(
  position: HeldPosition,
  { coin, kind, side, size }: { coin: string; kind: ReduceKind; side: Side; size: Decimal },
): void {
  const reducing: Side = position.direction === "long" ? "sell" : "buy"
  if (side !== reducing) {
    throw refusal(
      `The position in ${coin} is ${position.direction}, which only a \`${reducing}\` reduces; a \`${side}\` would add to it.`,
    )
  }
  const comparison = compareDecimals(size, decimalOf(position.size))
  if (kind === "tpsl" ? comparison !== 0 : comparison > 0) {
    throw refusal(
      kind === "tpsl"
        ? `A \`tpsl\` covers the whole position, whose size is ${position.size}; \`size\` ${formatExact(size)} is not that.`
        : `\`size\` ${formatExact(size)} is more than the position's size, ${position.size}; a reduce takes at most the size held.`,
    )
  }
}

/** The orders to sign: one reduce-only limit order for a `close` or a `limit` reduce, else a reduce-only trigger order for each leg. */
function actionOf(
  { asset }: ResolvedPerp,
  { side, tif, size, price, legs }: Pick<ReducePlan, "side" | "tif" | "size" | "price" | "legs">,
): OrderAction {
  if (tif === null || price === null) {
    const orders = legs.map((leg) => triggerOrder(asset, side === "buy", size, leg))
    return { type: "order", orders, grouping: "positionTpsl" }
  }
  const order = limitOrder(asset, side === "buy", { price, size, tif }, true)
  return { type: "order", orders: [order], grouping: "na" }
}

/** What a reduce signs and records: the ledger row is the market's coin and the size in units of 10^-`sz_decimals`. */
export function lockedReduce(plan: ReducePlan): VenuePlan {
  return lockedPlan(plan, REDUCE_LEDGER_KIND)
}

/**
 * The reduce the arguments mean, with every refusal that reads no price of the market: the arguments that do not go
 * with the kind, then the sender (a wallet with no key here is refused before the venue is asked anything), then the
 * market, found in the venue's listing (`not_found` for one it does not list), a spot pair or a delisted perp, the
 * steps of the size and of every price (each off-step value refused with the valid ones on either side), two equal
 * triggers and, against the position the wallet holds on the venue now, none held, a side that would add to it and a
 * size that does not fit it. What reads the market's prices is `checkReducePrices`.
 */
export async function buildReduce(args: ReduceArgs, { venue, runtime, stateDir }: VenueEnv): Promise<ReducePlan> {
  const { kind, side } = args
  checkKindArguments(args)
  const sender = await resolveAccount(args.account, "evm", runtime, stateDir)
  const listed = await resolveListedMarket(venue, args.coin, args.dex)
  const { market } = listed
  if (market.kind === "spot") {
    throw refusal(`${market.coin} is a spot pair, which holds no position to reduce; \`coin\` must be a perp.`)
  }
  if (market.delisted) {
    throw delistedRefusal(market.coin, venue.network.name)
  }
  const size = sizeOn(args.size, market)
  const price = args.price === undefined ? null : priceOn("price", args.price, market)
  const triggers = triggersOf(args, market)
  const position = await positionIn(venue, sender, market)
  checkAgainst(position, { coin: market.coin, kind, side, size })
  const figures = {
    side,
    tif: kind === "tpsl" ? null : kind === "close" ? "ioc" : (args.tif ?? "gtc"),
    size: formatExact(size),
    price: price === null ? null : formatExact(price),
    legs: legPlansOf(triggers, side, market.price_decimals),
  } satisfies Pick<ReducePlan, "side" | "tif" | "size" | "price" | "legs">
  const action = actionOf(market, figures)
  if (effectOf(action) !== "reduce") {
    throw new ToolError("internal_error", "A reduce was built that is not reduce-only on a perp; nothing was signed.")
  }
  return {
    network: venue.network,
    sender,
    market,
    path: marketPath(venue.network.key, market),
    kind,
    ...figures,
    position,
    prices: planPricesOf(listed.prices),
    action,
  }
}
