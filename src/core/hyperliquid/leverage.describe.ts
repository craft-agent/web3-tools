import type { CallDescription, CallFact, CallHeadline, ToolContext } from "../tool"
import { l1ActionWire } from "./action"
import { buildLeverage, type LeveragePlan } from "./leverage.build"
import type { LeverageArgs } from "./leverage.schema"
import { effectFact, marketFact } from "./venue.facts"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/** The headline of a change: what it changes of which market, on which network. */
function headlineOf({ change, market, network }: LeveragePlan): CallHeadline {
  const text =
    change.kind === "leverage"
      ? "Set the leverage of {coin} on {network}"
      : "Change the isolated margin of {coin} on {network}"
  return { text, values: { coin: market.coin, network: network.name } }
}

/** What the change sets or moves, as the call says it and never as the account holds it now. */
function changeFact({ change }: LeveragePlan): CallFact {
  if (change.kind === "leverage") {
    const text =
      change.mode === "cross" ? "set leverage to {leverage}x, cross" : "set leverage to {leverage}x, isolated"
    return { label: "Change", value: { text, values: { leverage: change.leverage } } }
  }
  const text =
    change.direction === "add"
      ? "add {amount} {token} to the isolated margin"
      : "remove {amount} {token} from the isolated margin"
  return { label: "Change", value: { text, values: { amount: change.amount, token: change.token } } }
}

/**
 * What a change's prompt names as its targets: the wallet and the market, each on its network, so an "always" answer
 * covers that wallet on that market only.
 */
export async function leverageTargets(args: LeverageArgs, ctx: ToolContext, deps: VenueDeps): Promise<string[]> {
  const { network, sender, path } = await buildLeverage(args, venueEnv(args.network, ctx, deps))
  return [`account:${network.key}/${sender.address}`, `market:${path}`]
}

/**
 * What the change will do, for the person approving it: its effect, the market, and the leverage it sets or the margin
 * it moves. The change is built and checked as `execute` will, so one the venue would refuse, or a position that is not
 * there or not isolated, is refused here. What the account holds now is in no description, since it moves; the pins
 * hold what is signed, without the nonce and the expiry, which `execute` takes.
 */
export async function describeLeverage(
  args: LeverageArgs,
  ctx: ToolContext,
  deps: VenueDeps,
): Promise<CallDescription> {
  const plan = await buildLeverage(args, venueEnv(args.network, ctx, deps))
  return {
    headline: headlineOf(plan),
    facts: [effectFact(plan.action), marketFact(plan.market), changeFact(plan)],
    pins: {
      network: plan.network.key,
      sender: plan.sender.address,
      action: JSON.stringify(l1ActionWire(plan.action)),
    },
  }
}
