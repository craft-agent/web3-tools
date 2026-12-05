import type { CallMeasure, ToolBounds, ToolContext } from "../tool"
import { add } from "./decimal"
import { effectOf } from "./effect"
import { marketBound } from "./market.bound"
import { buildModify } from "./modify.build"
import type { ModifyArgs } from "./modify.schema"
import { SPOT_EXPOSURE, SPOT_LEVERAGE, ORDER_BOUNDS } from "./order.bounds"
import { orderWorth, readHeldExposure, readLeverage, wholeUnits } from "./order.exposure"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/** What a grant over `web3_hyperliquid_modify` can limit beyond its targets, rate and expiry. */
export const MODIFY_BOUNDS: ToolBounds = {
  market: marketBound("a modify"),
  notional: ORDER_BOUNDS.notional!,
  increase: {
    kind: "allow",
    description:
      "Whether the modify may be of an order that can add exposure: any order that is not reduce-only on a perp, a smaller size included, since the new order can fill where the old one could not. A grant that sets it to false covers only modifies of reduce-only orders on a perp.",
  },
  leverage: ORDER_BOUNDS.leverage!,
  exposure: {
    kind: "max",
    description:
      "The most the wallet may hold on the order's dex once the modify is taken, in whole units of the dex's collateral token: its positions' value, its open orders that are not reduce-only except the one the modify replaces, and the new order itself unless it is reduce-only, whoever opened them, read from the venue when the grant is checked. A spot order fits no grant that sets it.",
  },
}

/**
 * This modify's value for each bound of `MODIFY_BOUNDS`. The modify is built as `execute` builds it, so a call the gate
 * refuses has no measure, and the market's prices come from that same listing. `increase` is whether the effect is
 * `increase`. A perp's leverage and the account's holdings on its dex are read from the venue, and any read that fails
 * is thrown, which leaves the call with no measure. The order the modify replaces is taken off what the account holds
 * and the new one added unless it is reduce-only. A spot order is measured with no read: leverage 1, and an exposure no
 * bound covers.
 */
export async function measureModify(args: ModifyArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallMeasure> {
  const env = venueEnv(args.network, ctx, deps)
  const plan = await buildModify(args, env)
  const worth = orderWorth(plan)
  const { market, path } = plan
  const measured = { market: path, notional: wholeUnits(worth), increase: effectOf(plan.action) === "increase" }
  if (market.kind === "spot") return { ...measured, leverage: SPOT_LEVERAGE, exposure: SPOT_EXPOSURE }
  const user = plan.sender.address.toLowerCase()
  const [leverage, held] = await Promise.all([
    readLeverage(env.venue, user, market.coin),
    readHeldExposure(env.venue, user, market.dex.name, plan.oid),
  ])
  return { ...measured, leverage, exposure: wholeUnits(plan.reduceOnly ? held : add(held, worth)) }
}
