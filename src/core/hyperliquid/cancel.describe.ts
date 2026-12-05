import type { CallDescription, CallFact, CallHeadline, CallText, ToolContext } from "../tool"
import { l1ActionWire } from "./action"
import { buildCancel, type CancelPlan } from "./cancel.build"
import type { CancelArgs } from "./cancel.schema"
import { effectFact, marketFact } from "./venue.facts"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

const ORDER_ID_LABEL = "Order ids"
const CLIENT_ID_LABEL = "Client order ids"

/** The headline of a cancel: how many orders, on which network; the count takes the English form for one or many. */
function headlineOf({ keys, network }: CancelPlan): CallHeadline {
  const text = keys.ids.length === 1 ? "Cancel {count} order on {network}" : "Cancel {count} orders on {network}"
  return { text, values: { count: String(keys.ids.length), network: network.name } }
}

function ordersFact({ keys }: CancelPlan): CallFact {
  const text = keys.ids.length === 1 ? "{count} order" : "{count} orders"
  return { label: "Orders", value: { text, values: { count: keys.ids.length } } }
}

/** The ids one a line, which ten client ids do not fit a fact for. */
function idsText({ keys }: CancelPlan): CallText {
  return { label: keys.by === "oid" ? ORDER_ID_LABEL : CLIENT_ID_LABEL, body: keys.ids.join("\n") }
}

/**
 * What a cancel's prompt names as its targets: the wallet and the market, each on its network, so an "always" answer
 * covers that wallet on that market only.
 */
export async function cancelTargets(args: CancelArgs, ctx: ToolContext, deps: VenueDeps): Promise<string[]> {
  const { network, sender, path } = await buildCancel(args, venueEnv(args.network, ctx, deps))
  return [`account:${network.key}/${sender.address}`, `market:${path}`]
}

/**
 * What the cancel will do, for the person approving it: its effect, the market and how many orders, with the ids as
 * the text. Nothing that moves with the market or the clock is in it; the pins hold what is signed, without the
 * nonce and the expiry, which `execute` takes.
 */
export async function describeCancel(args: CancelArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallDescription> {
  const plan = await buildCancel(args, venueEnv(args.network, ctx, deps))
  return {
    headline: headlineOf(plan),
    facts: [effectFact(plan.action), marketFact(plan.market), ordersFact(plan)],
    text: idsText(plan),
    pins: {
      network: plan.network.key,
      sender: plan.sender.address,
      action: JSON.stringify(l1ActionWire(plan.action)),
    },
  }
}
