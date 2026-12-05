import { z } from "zod"
import type { FakeHttpAnswer } from "../http/testing"
import { ASSET_IDS_PER_DEX, BUILDER_ASSET_BASE, SPOT_ASSET_BASE, spotAssetId } from "./assets"
import { absolute, compareDecimals, formatExact, multiply } from "./decimal"
import type { FakeAccount } from "./testing.account"
import type { FakeOrderInput } from "./testing.orders"
import type { FakeDex, FakeMarket, FakeNetworkState } from "./testing.state"
import { decimalOf } from "./venue.decimal"

/** What the venue says of an order whose price is off its tick: the order's own status, never a failure of the action. */
export const PRICE_OFF_TICK = "Price must be divisible by tick size."
/** What the venue says of an order whose size has more decimals than the market takes. */
export const SIZE_OFF_STEP = "Order has invalid size."
/** What the venue says of an order worth under 10 of the quote token that is not reduce-only. */
export const BELOW_MINIMUM_VALUE = "Order must have minimum value of $10."
/** What the venue says of an immediate-or-cancel order that crosses nothing. */
export const NO_MATCH = "Order could not immediately match against any resting orders."
/** What the venue says of a post-only order that would have taken the mid. */
export const WOULD_CROSS = "Post only order would have immediately matched."
/** What the venue says of an order on an asset it does not list. */
export const UNKNOWN_ASSET = "Order has invalid asset."
/** What the fake says of an order of an action in which another was refused: none of the action is placed. */
export const NOT_PLACED = "Order was not placed because another order of the action was refused."
/** What the venue says of a reduce-only order that would add to the position or turn it over. */
export const WOULD_INCREASE = "Reduce only order would increase position."

const MIN_ORDER_VALUE = { units: 10n, scale: 0 }
const SIGNIFICANT_FIGURES = 5
const PERP_DECIMALS = 6
const SPOT_DECIMALS = 8

/** One order as the venue's wire writes it: its asset, side, price, size, reduce-only flag, client order id and type. */
export const wireOrder = z.looseObject({
  a: z.number().int(),
  b: z.boolean(),
  p: z.string(),
  s: z.string(),
  r: z.boolean(),
  c: z.string().optional(),
  t: z.union([
    z.object({ limit: z.object({ tif: z.enum(["Gtc", "Alo", "Ioc"]) }) }),
    z.object({ trigger: z.object({ isMarket: z.boolean(), triggerPx: z.string(), tpsl: z.enum(["tp", "sl"]) }) }),
  ]),
})

const orderAction = z.looseObject({
  orders: z.array(wireOrder).min(1).max(3),
  grouping: z.enum(["na", "normalTpsl", "positionTpsl"]),
})

/** One order as the venue's wire reads it. */
export type WireOrder = z.output<typeof wireOrder>

/** The orders of an order action as the venue reads them; `undefined` when it cannot. */
export function readOrders(action: Record<string, unknown>): WireOrder[] | undefined {
  const parsed = orderAction.safeParse(action)
  return parsed.success ? parsed.data.orders : undefined
}

/** What the venue lists for the asset an order names: its coin, its size decimals, its mid and whether it is a spot pair. */
export type Listing = { coin: string; szDecimals: number; maxDecimals: number; mid: string | null; spot: boolean }

/** The perp the asset id `asset` names: its market, its place in the dex that lists it, and that dex; `undefined` for an id that is no perp's or not listed. */
export function perpOf(
  state: FakeNetworkState,
  asset: number,
): { dex: FakeDex; index: number; market: FakeMarket } | undefined {
  if (asset >= SPOT_ASSET_BASE && asset < BUILDER_ASSET_BASE) return undefined
  const own = asset < SPOT_ASSET_BASE
  const dex = state.dexs[own ? 0 : Math.floor((asset - BUILDER_ASSET_BASE) / ASSET_IDS_PER_DEX)]
  const index = own ? asset : (asset - BUILDER_ASSET_BASE) % ASSET_IDS_PER_DEX
  const market = dex?.markets[index]
  return dex && market ? { dex, index, market } : undefined
}

/** What the venue lists for `asset`: `undefined` for an asset it does not list. */
export function listingOf(state: FakeNetworkState, asset: number): Listing | undefined {
  if (asset >= SPOT_ASSET_BASE && asset < BUILDER_ASSET_BASE) {
    const pair = state.pairs.find((entry) => spotAssetId(entry.index) === asset)
    const base = state.tokens.find((token) => token.index === pair?.tokens[0])
    if (!pair || !base) return undefined
    const [, figures] = state.spotMetaAndAssetCtxs() as [unknown, { coin: string; midPx: string | null }[]]
    const mid = figures.find((entry) => entry.coin === pair.name)?.midPx ?? null
    return { coin: pair.name, szDecimals: base.szDecimals, maxDecimals: SPOT_DECIMALS, mid, spot: true }
  }
  const perp = perpOf(state, asset)
  if (!perp) return undefined
  const { dex, index, market } = perp
  const [, figures] = state.metaAndAssetCtxs(dex.name) as [unknown, { midPx: string | null }[]]
  const { szDecimals } = market
  return { coin: market.name, szDecimals, maxDecimals: PERP_DECIMALS, mid: figures[index]?.midPx ?? null, spot: false }
}

/** The venue's tick rule, worked out from the digits of the text: a whole number, or 5 significant figures and the decimals the market allows. */
function isOnTick(price: string, { maxDecimals, szDecimals }: Listing): boolean {
  const [whole = "", rawFraction = ""] = price.split(".")
  const fraction = rawFraction.replace(/0+$/, "")
  if (fraction === "") return true
  return (
    fraction.length <= maxDecimals - szDecimals &&
    `${whole}${fraction}`.replace(/^0+/, "").length <= SIGNIFICANT_FIGURES
  )
}

function isOnSizeStep(size: string, { szDecimals }: Listing): boolean {
  return (size.split(".")[1] ?? "").replace(/0+$/, "").length <= szDecimals
}

/** Whether a limit price at `price` takes the mid: a buy at or above it, a sell at or below it. */
export function crosses(order: WireOrder, mid: string | null): boolean {
  if (mid === null) return false
  const side = compareDecimals(decimalOf(order.p), decimalOf(mid))
  return order.b ? side >= 0 : side <= 0
}

/** The venue's refusal of one order on its own, as the sentence of its status: a price off its tick, a size off its step, a value under the minimum. */
export function checkOrder(order: WireOrder, listing: Listing): string | undefined {
  const price = "trigger" in order.t ? order.t.trigger.triggerPx : order.p
  if (!isOnTick(order.p, listing) || !isOnTick(price, listing)) return PRICE_OFF_TICK
  if (!isOnSizeStep(order.s, listing)) return SIZE_OFF_STEP
  const value = multiply(decimalOf(order.s), decimalOf(order.p))
  return !order.r && compareDecimals(value, MIN_ORDER_VALUE) < 0 ? BELOW_MINIMUM_VALUE : undefined
}

/**
 * The venue's refusal of a reduce-only limit order against the position `size` (signed, negative for a short): one
 * that would add to the position (no position, or its own side) or, when it fills at once, turn it over. A trigger
 * order is not judged here, and an order that is not reduce-only never is.
 */
export function reduceProblem(order: WireOrder, size: string, fillsNow: boolean): string | undefined {
  if (!order.r || "trigger" in order.t) return undefined
  const held = decimalOf(size)
  if (held.units === 0n || order.b === held.units > 0n) return WOULD_INCREASE
  return fillsNow && compareDecimals(decimalOf(order.s), absolute(held)) > 0 ? WOULD_INCREASE : undefined
}

/** The venue's refusal of a post-only order that would take the mid, or an immediate-or-cancel order that would not. */
export function placementProblem(order: WireOrder, mid: string | null): string | undefined {
  const tif = "limit" in order.t ? order.t.limit.tif : "Ioc"
  const takes = crosses(order, mid)
  if (tif === "Alo" && takes) return WOULD_CROSS
  return tif === "Ioc" && !takes ? NO_MATCH : undefined
}

function inputOf(order: WireOrder, coin: string, extra: Partial<FakeOrderInput> = {}): FakeOrderInput {
  const tif = "limit" in order.t ? order.t.limit.tif : undefined
  return {
    coin,
    side: order.b ? "B" : "A",
    price: order.p,
    size: order.s,
    reduceOnly: order.r,
    ...(order.c !== undefined && { cloid: order.c }),
    ...(tif !== undefined && { tif }),
    ...extra,
  }
}

/**
 * A trigger leg as an order the account holds: it fires above the trigger for a buy stop or a sell take-profit, else
 * below. `positionTpsl` marks a leg that belongs to the position and not to an order.
 */
export function legInput(leg: WireOrder, coin: string, positionTpsl = false): FakeOrderInput {
  const trigger = "trigger" in leg.t ? leg.t.trigger : undefined
  if (!trigger) return inputOf(leg, coin)
  const above = leg.b === (trigger.tpsl === "sl")
  const condition = `Price ${above ? "above" : "below"} ${trigger.triggerPx}`
  return inputOf(leg, coin, {
    type: trigger.tpsl === "tp" ? "Take Profit Market" : "Stop Market",
    trigger: { price: trigger.triggerPx, condition, positionTpsl },
  })
}

/**
 * Places the main order the way the venue does: refused with a sentence as its status, filled whole at the mid when it
 * crosses (a post-only one that crosses is refused, an immediate-or-cancel one that does not is refused too), or
 * resting with its trigger legs attached. A perp's position changes by the size filled; a spot balance is not kept.
 */
export function placeMain(
  account: FakeAccount,
  order: WireOrder,
  legs: WireOrder[],
  listing: Listing,
  now: number,
): { status: unknown; resting: boolean } | { error: string } {
  const problem = placementProblem(order, listing.mid)
  if (problem !== undefined) return { error: problem }
  const takes = crosses(order, listing.mid)
  if (!takes) {
    const oid = account.placeOrder(
      inputOf(order, listing.coin, { children: legs.map((leg) => legInput(leg, listing.coin)) }),
      "open",
      now,
    )
    return { status: { resting: { oid, ...(order.c !== undefined && { cloid: order.c }) } }, resting: true }
  }
  const mid = formatExact(decimalOf(listing.mid ?? "0"))
  const oid = account.placeOrder(inputOf(order, listing.coin, { size: "0.0", origSize: order.s }), "filled", now)
  if (!listing.spot) account.applyFill(listing.coin, `${order.b ? "" : "-"}${order.s}`)
  const filled = { totalSz: order.s, avgPx: mid, oid, ...(order.c !== undefined && { cloid: order.c }) }
  return { status: { filled }, resting: false }
}

/**
 * The venue's answer to an order action: one status per order, in order. An order its rules refuse is an `error`
 * status, not a refused action, and so is a reduce-only order that would add to the position or turn it over. The legs
 * of `normalTpsl` answer `waitingForFill` while the main order rests and `waitingForTrigger` once it filled, and then
 * rest as trigger orders of their own.
 */
export function placeOrders(
  state: FakeNetworkState,
  account: FakeAccount,
  orders: WireOrder[],
  now: number,
): FakeHttpAnswer {
  const [main, ...legs] = orders as [WireOrder, ...WireOrder[]]
  const answer = (statuses: unknown[]): FakeHttpAnswer => ({
    json: { status: "ok", response: { type: "order", data: { statuses } } },
  })
  const listing = listingOf(state, main.a)
  if (!listing) return answer(orders.map(() => ({ error: UNKNOWN_ASSET })))
  const problems = orders.map((order) => checkOrder(order, listing))
  if (problems.some((problem) => problem !== undefined)) {
    return answer(problems.map((problem) => ({ error: problem ?? NOT_PLACED })))
  }
  const grows = reduceProblem(main, account.positionSize(listing.coin), crosses(main, listing.mid))
  if (grows !== undefined) return answer([{ error: grows }, ...legs.map(() => ({ error: NOT_PLACED }))])
  const placed = placeMain(account, main, legs, listing, now)
  if ("error" in placed) return answer([{ error: placed.error }, ...legs.map(() => ({ error: NOT_PLACED }))])
  if (!placed.resting) for (const leg of legs) account.placeOrder(legInput(leg, listing.coin), "open", now)
  return answer([placed.status, ...legs.map(() => (placed.resting ? "waitingForFill" : "waitingForTrigger"))])
}
