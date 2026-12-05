import type { CallMeasure, ToolBounds, ToolContext } from "../tool"
import { effectOf } from "./effect"
import { buildLeverage } from "./leverage.build"
import type { LeverageArgs } from "./leverage.schema"
import { marketBound } from "./market.bound"
import { wholeUnits } from "./order.exposure"
import type { VenueDeps } from "./venue"
import { decimalOf } from "./venue.decimal"
import { venueEnv } from "./write"

/** What a grant over `web3_hyperliquid_leverage` can limit beyond its targets, rate and expiry. */
export const LEVERAGE_BOUNDS: ToolBounds = {
  market: marketBound("a leverage or margin change"),
  leverage: {
    kind: "max",
    description:
      "The leverage a leverage change sets, as the whole number it is written as (5 for 5x), cross or isolated alike; 0 for a margin change, which sets none. A grant that sets it covers leverage changes up to that number and every margin change.",
  },
  margin: {
    kind: "max",
    description:
      "The most isolated margin a margin change may remove, in whole units of the token its market settles in (USDC for most perps, the dex's collateral token for a builder dex's), rounded up; 0 for margin added and for a leverage change. Nothing is converted between tokens. A grant that sets it covers removals up to that amount, and every addition and leverage change.",
  },
  increase: {
    kind: "allow",
    description:
      "Whether the change may add to the account's exposure: every leverage change does, since the venue sets what it is told whatever the account holds, and so does removing isolated margin. A grant that sets it to false covers only adding isolated margin, and forbids every leverage change and every removal.",
  },
}

/**
 * This change's value for each bound of `LEVERAGE_BOUNDS`. The change is built as `execute` builds it, so a call the
 * gate refuses has no measure, and nothing is read beyond what the build reads. `leverage` is the leverage a leverage
 * change sets and `margin` the margin a margin change removes, rounded up to a whole unit; each is 0 for the other
 * kind, and `margin` for margin added. `increase` is whether the effect is `increase`.
 */
export async function measureLeverage(args: LeverageArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallMeasure> {
  const plan = await buildLeverage(args, venueEnv(args.network, ctx, deps))
  const { change } = plan
  const removed = change.kind === "margin" && change.direction === "remove"
  return {
    market: plan.path,
    leverage: change.kind === "leverage" ? change.leverage : 0,
    margin: removed ? wholeUnits(decimalOf(change.amount)) : 0,
    increase: effectOf(plan.action) === "increase",
  }
}
