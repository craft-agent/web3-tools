import type { CallMeasure, ToolBounds, ToolContext } from "../tool"
import { compareDecimals } from "./decimal"
import { marketBound } from "./market.bound"
import { orderWorth, wholeUnits } from "./order.exposure"
import { buildReduce, type ReducePlan } from "./reduce.build"
import type { ReduceArgs } from "./reduce.schema"
import type { VenueDeps } from "./venue"
import { decimalOf } from "./venue.decimal"
import { venueEnv } from "./write"

/** What a grant over `web3_hyperliquid_reduce` can limit beyond its targets, rate and expiry. */
export const REDUCE_BOUNDS: ToolBounds = {
  market: marketBound("a reduce"),
  notional: {
    kind: "max",
    description:
      "The most a reduce may move, in whole units of the token its market settles in (USDC for most perps, the dex's collateral token for a builder dex's): its size times the higher of the price it trades at (for a take-profit and stop-loss, the higher trigger) and the market's, rounded up. Nothing is converted between tokens.",
  },
}

/** The price a reduce trades at, as far as it is known before the market's: its own price, or for a `tpsl` the higher of its triggers. */
function pricedAt({ price, legs }: Pick<ReducePlan, "price" | "legs">): string {
  if (price !== null) return price
  return legs.map(({ trigger }) => trigger).reduce((a, b) => (compareDecimals(decimalOf(a), decimalOf(b)) >= 0 ? a : b))
}

/**
 * This reduce's value for each bound of `REDUCE_BOUNDS`. The reduce is built as `execute` builds it, so a call the gate
 * refuses has no measure, and the market's prices come from that same listing; nothing else is read beyond the
 * position the build reads. A reduce adds no exposure, so the account's holdings are not measured.
 */
export async function measureReduce(args: ReduceArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallMeasure> {
  const plan = await buildReduce(args, venueEnv(args.network, ctx, deps))
  const worth = orderWorth({ size: plan.size, price: pricedAt(plan), prices: plan.prices })
  return { market: plan.path, notional: wholeUnits(worth) }
}
