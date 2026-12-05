import type { CallDescription, CallFact, CallHeadline, ToolContext } from "../tool"
import { l1ActionWire } from "./action"
import { buildModify, type ModifyPlan } from "./modify.build"
import type { ModifyArgs } from "./modify.schema"
import { effectFact, marketFact, notionalFact, priceFact, sizeFact } from "./venue.facts"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/** The order as the person reads it: its side, that it is a limit order and its time in force, then `reduce-only` where it is. */
const ORDER_TEXT = {
  buy: {
    gtc: ["buy limit, good till canceled", "buy limit, good till canceled, reduce-only"],
    alo: ["buy limit, post only", "buy limit, post only, reduce-only"],
    ioc: ["buy limit, fills now or not at all", "buy limit, fills now or not at all, reduce-only"],
  },
  sell: {
    gtc: ["sell limit, good till canceled", "sell limit, good till canceled, reduce-only"],
    alo: ["sell limit, post only", "sell limit, post only, reduce-only"],
    ioc: ["sell limit, fills now or not at all", "sell limit, fills now or not at all, reduce-only"],
  },
} as const

/** The headline of a modify: the market and the network. */
function headlineOf({ market, network }: ModifyPlan): CallHeadline {
  return { text: "Modify an order on {coin} on {network}", values: { coin: market.coin, network: network.name } }
}

/** What the order is, which the new one keeps: its side, time in force and whether it is reduce-only. */
function orderFact({ side, tif, reduceOnly }: ModifyPlan): CallFact {
  return { label: "Order", value: { text: ORDER_TEXT[side][tif][reduceOnly ? 1 : 0] } }
}

/** The order that is replaced, by the id the call gave. */
function replacesFact({ target }: ModifyPlan): CallFact {
  return target.by === "oid"
    ? { label: "Replaces", value: { text: "order {oid}", values: { oid: target.id } } }
    : { label: "Replaces", value: { text: "client order {cloid}", values: { cloid: target.id } } }
}

/**
 * What a modify's prompt names as its targets: the wallet and the market, each on its network, so an "always" answer
 * covers that wallet on that market only.
 */
export async function modifyTargets(args: ModifyArgs, ctx: ToolContext, deps: VenueDeps): Promise<string[]> {
  const { network, sender, path } = await buildModify(args, venueEnv(args.network, ctx, deps))
  return [`account:${network.key}/${sender.address}`, `market:${path}`]
}

/**
 * What the modify will do, for the person approving it: its effect, the market, the order it keeps the side, time in
 * force and reduce-only flag of, the order it replaces, and the new order's price, size and worth. The order is read
 * from the venue and the modify checked as `execute` will, so one the venue would refuse or an order that is no longer
 * open is refused here. The old order's own price and size are in no description, since they move with every fill; the
 * pins hold what is signed, without the new client order id, the nonce and the expiry, which `execute` takes.
 */
export async function describeModify(args: ModifyArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallDescription> {
  const plan = await buildModify(args, venueEnv(args.network, ctx, deps))
  return {
    headline: headlineOf(plan),
    facts: [
      effectFact(plan.action),
      marketFact(plan.market),
      orderFact(plan),
      replacesFact(plan),
      priceFact(plan.price, false),
      sizeFact(plan.size, plan.market.coin),
      notionalFact(plan.notional, plan.quote),
    ],
    pins: {
      network: plan.network.key,
      sender: plan.sender.address,
      action: JSON.stringify(l1ActionWire(plan.action)),
    },
  }
}
