import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { resolveAccount } from "../signer/accounts"
import type { WriteSender } from "../write/types"
import { formatExact } from "./decimal"
import { marketPath } from "./market.path"
import { ORDER_LEDGER_KIND, type OrderAction } from "./order.cloid"
import {
  limitOrder,
  notionalOf,
  planPricesOf,
  priceOn,
  sizeOn,
  triggersOf,
  type OrderTif,
  type PlanPrices,
} from "./order.figures"
import { checkTriggerSide, legPlansOf, oppositeSide, triggerOrder, type OrderLegPlan } from "./order.legs"
import { lockedPlan } from "./order.locked"
import { quoteTokenOf } from "./order.quote"
import { delistedRefusal, refusal } from "./order.refusal"
import type { OrderArgs } from "./order.schema"
import { resolveListedMarket, type ResolvedMarket } from "./resolve"
import type { VenueEnv, VenuePlan } from "./write.driver"

/** Everything an order is, resolved once: the one action `describe`, `gate` and `execute` all mean, and the prices its market gave. */
export type OrderPlan = {
  network: HyperliquidNetwork
  sender: WriteSender
  market: ResolvedMarket
  /** The path of the market a grant's `market` bound is measured as. */
  path: string
  /** The token the order's notional is in: a spot pair's quote token, or the margin token of a perp's dex. */
  quote: string
  side: OrderArgs["side"]
  type: OrderArgs["type"]
  tif: OrderTif
  size: string
  price: string
  /** Size times price, exact, in `quote`. */
  notional: string
  legs: OrderLegPlan[]
  /** The prices the listing gave when the plan was built; they decide nothing the plan signs and are checked by `checkOrderPrices`. */
  prices: PlanPrices
  /** The action to sign: the order, then its legs in the order take-profit, stop-loss, without client order ids. */
  action: OrderAction
}

/** The orders to sign: the order itself, then each leg as the reduce-only trigger order on the other side. */
function actionOf(
  market: ResolvedMarket,
  { side, tif, size, price, legs }: Pick<OrderPlan, "side" | "tif" | "size" | "price" | "legs">,
): OrderAction {
  const main = limitOrder(market.asset, side === "buy", { price, size, tif }, false)
  const triggers = legs.map((leg) => triggerOrder(market.asset, side === "sell", size, leg))
  return { type: "order", orders: [main, ...triggers], grouping: triggers.length === 0 ? "na" : "normalTpsl" }
}

/** What an order signs and records: the ledger row is the market's coin and the size in units of 10^-`sz_decimals`. */
export function lockedOrder(plan: OrderPlan): VenuePlan {
  return lockedPlan(plan, ORDER_LEDGER_KIND)
}

/**
 * The order the arguments mean, with every refusal that reads no price of the market: `tif` with a market order, then
 * the sender (a wallet with no key here is refused before the venue is asked anything), then the market, found in the
 * venue's listing (`not_found` for one it does not list, and a spot ticker that is not one exact match is refused with
 * candidates), a delisted market, legs on a spot pair, the steps of the size and of every price (each off-step value
 * refused with the valid ones on either side), a notional under 10, two equal triggers and, for a limit order, a
 * trigger that would fire at once against its limit price. What reads the market's prices is `checkOrderPrices`.
 */
export async function buildOrder(args: OrderArgs, { venue, runtime, stateDir }: VenueEnv): Promise<OrderPlan> {
  const { side, type } = args
  if (type === "market" && args.tif !== undefined) {
    throw refusal(
      "`tif` is for limit orders; a market order is an immediate-or-cancel limit order at its `price`, so leave `tif` out.",
    )
  }
  const sender = await resolveAccount(args.account, "evm", runtime, stateDir)
  const listed = await resolveListedMarket(venue, args.coin, args.dex)
  const { market } = listed
  if (market.kind === "perp" && market.delisted) {
    throw delistedRefusal(market.coin, venue.network.name)
  }
  if (market.kind === "spot" && (args.tp !== undefined || args.sl !== undefined)) {
    throw refusal("`tp` and `sl` are for perps: a spot pair has no position for a leg to close.")
  }
  const size = sizeOn(args.size, market)
  const price = priceOn("price", args.price, market)
  const triggers = triggersOf(args, market)
  const quote = await quoteTokenOf(venue, listed)
  const notional = notionalOf(size, price, quote)
  if (type === "limit") {
    for (const { kind, trigger } of triggers) checkTriggerSide(side, kind, trigger, price, "limit `price`")
  }
  const tif: OrderTif = type === "market" ? "ioc" : (args.tif ?? "gtc")
  const legs = legPlansOf(triggers, oppositeSide(side), market.price_decimals)
  const figures = { side, tif, size: formatExact(size), price: formatExact(price), legs }
  return {
    network: venue.network,
    sender,
    market,
    path: marketPath(venue.network.key, market),
    quote,
    type,
    ...figures,
    notional: formatExact(notional),
    prices: planPricesOf(listed.prices),
    action: actionOf(market, figures),
  }
}
