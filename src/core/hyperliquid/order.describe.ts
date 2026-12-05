import type { CallDescription, CallFact, CallHeadline, ToolContext } from "../tool"
import { l1ActionWire } from "./action"
import { buildOrder, type OrderLegPlan, type OrderPlan } from "./order.build"
import { checkOrderPrices } from "./order.prices"
import type { OrderArgs } from "./order.schema"
import { effectFact, marketFact } from "./venue.facts"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

const LEG_LABELS = { tp: "Take profit", sl: "Stop loss" } as const

/** The headline of an order: its side, size and market, on which network. */
function headlineOf({ side, size, market, network }: OrderPlan): CallHeadline {
  const text = side === "buy" ? "Buy {size} {coin} on {network}" : "Sell {size} {coin} on {network}"
  return { text, values: { size, coin: market.coin, network: network.name } }
}

/** How the order is placed: a market order fills now or not at all, a limit order rests or fills as `tif` says. */
function orderFact({ type, tif }: OrderPlan): CallFact {
  if (type === "market") return { label: "Order", value: { text: "market, fills now or not at all" } }
  const text = { gtc: "limit, good till canceled", alo: "limit, post only", ioc: "limit, fills now or not at all" }[tif]
  return { label: "Order", value: { text } }
}

/** The price the order is given: a limit price is the best the order fills at, a market order's the worst. */
function priceFact({ type, price }: OrderPlan): CallFact {
  const text = type === "limit" ? "at {price} or better" : "at {price} at the worst"
  return { label: "Price", value: { text, values: { price } } }
}

/** A leg's trigger and the worst price it fills at: a leg that closes a buy sells down to it, one that closes a sell buys up to it. */
function legFact(leg: OrderLegPlan, { side }: OrderPlan): CallFact {
  const text =
    side === "buy" ? "triggers at {trigger}, fills down to {price}" : "triggers at {trigger}, fills up to {price}"
  return { label: LEG_LABELS[leg.kind], value: { text, values: { trigger: leg.trigger, price: leg.price } } }
}

/** What the order is worth in the market's quote token: its size times its price, exact. */
function notionalFact({ notional, quote }: OrderPlan): CallFact {
  return { label: "Notional", value: { text: "{notional} {token}", values: { notional, token: quote } } }
}

/**
 * What an order's prompt names as its targets: the wallet and the market, each on its network, so an "always" answer
 * covers that wallet on that market only.
 */
export async function orderTargets(args: OrderArgs, ctx: ToolContext, deps: VenueDeps): Promise<string[]> {
  const { network, sender, path } = await buildOrder(args, venueEnv(args.network, ctx, deps))
  return [`account:${network.key}/${sender.address}`, `market:${path}`]
}

/**
 * What the order will do, for the person approving it: its effect, the market, how it is placed, its price, its legs,
 * its size and what it is worth. The order is built and checked as `execute` will, so one the venue would refuse or
 * the market has moved past is refused here. Nothing that moves with the market or the clock is in it, the mid
 * included; the pins hold what is signed, without the client order ids, the nonce and the expiry, which `execute` takes.
 */
export async function describeOrder(args: OrderArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallDescription> {
  const plan = await buildOrder(args, venueEnv(args.network, ctx, deps))
  checkOrderPrices(plan)
  return {
    headline: headlineOf(plan),
    facts: [
      effectFact(plan.action),
      marketFact(plan.market),
      orderFact(plan),
      priceFact(plan),
      ...plan.legs.map((leg) => legFact(leg, plan)),
      { label: "Size", value: { text: "{size} {coin}", values: { size: plan.size, coin: plan.market.coin } } },
      notionalFact(plan),
    ],
    pins: {
      network: plan.network.key,
      sender: plan.sender.address,
      action: JSON.stringify(l1ActionWire(plan.action)),
    },
  }
}
