import type { CallDescription, CallFact, CallHeadline, ToolContext } from "../tool"
import { l1ActionWire } from "./action"
import { buildReduce, type ReducePlan } from "./reduce.build"
import { checkReducePrices } from "./reduce.prices"
import type { ReduceArgs } from "./reduce.schema"
import { effectFact, legFact, marketFact, priceFact, sizeFact } from "./venue.facts"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

const LIMIT_TEXT = {
  gtc: "reduce-only limit, good till canceled",
  alo: "reduce-only limit, post only",
  ioc: "reduce-only limit, fills now or not at all",
} as const

/** The headline of a reduce: how much of which market, on which network. */
function headlineOf({ size, market, network }: ReducePlan): CallHeadline {
  return { text: "Reduce {coin} by {size} on {network}", values: { coin: market.coin, size, network: network.name } }
}

/** How the reduce is placed: a close fills now or not at all, a limit order rests or fills as `tif` says, a take-profit and stop-loss wait for their triggers. */
function orderFact({ kind, tif }: ReducePlan): CallFact {
  const text =
    kind === "close"
      ? "close, fills now or not at all"
      : tif === null
        ? "take profit and stop loss on the position"
        : LIMIT_TEXT[tif]
  return { label: "Order", value: { text } }
}

/** The side of the reduce and the position it reduces. */
function sideFact({ side }: ReducePlan): CallFact {
  return { label: "Side", value: { text: side === "sell" ? "sell, reducing a long" : "buy, reducing a short" } }
}

/**
 * What a reduce's prompt names as its targets: the wallet and the market, each on its network, so an "always" answer
 * covers that wallet on that market only.
 */
export async function reduceTargets(args: ReduceArgs, ctx: ToolContext, deps: VenueDeps): Promise<string[]> {
  const { network, sender, path } = await buildReduce(args, venueEnv(args.network, ctx, deps))
  return [`account:${network.key}/${sender.address}`, `market:${path}`]
}

/**
 * What the reduce will do, for the person approving it: its effect, the market, how it is placed, the side and what it
 * reduces, its price or its legs, and its size. The reduce is built and checked as `execute` will, so one the venue
 * would refuse, one that does not fit the position and one the market has moved past is refused here. The position and
 * the prices are in no description, since they move; the pins hold what is signed, without the client order ids, the
 * nonce and the expiry, which `execute` takes.
 */
export async function describeReduce(args: ReduceArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallDescription> {
  const plan = await buildReduce(args, venueEnv(args.network, ctx, deps))
  checkReducePrices(plan)
  return {
    headline: headlineOf(plan),
    facts: [
      effectFact(plan.action),
      marketFact(plan.market),
      orderFact(plan),
      sideFact(plan),
      ...(plan.price === null ? [] : [priceFact(plan.price, plan.kind === "close")]),
      ...plan.legs.map((leg) => legFact(leg, plan.side === "sell")),
      sizeFact(plan.size, plan.market.coin),
    ],
    pins: {
      network: plan.network.key,
      sender: plan.sender.address,
      action: JSON.stringify(l1ActionWire(plan.action)),
    },
  }
}
