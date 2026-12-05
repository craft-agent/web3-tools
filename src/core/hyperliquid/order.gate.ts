import type { ToolContext } from "../tool"
import { buildOrder } from "./order.build"
import type { OrderArgs } from "./order.schema"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/**
 * Every refusal that needs no answer from the person and no price of the market, before anyone is asked: `tif` with a
 * market order, a sender with no key here, the network, a market the venue does not list or has delisted, a spot ticker
 * that is not one exact match, legs on a spot pair, a size or a price off its step, an order worth under 10 and two
 * equal triggers, and, for a limit order, a trigger that would fire at once. Nothing is signed or posted. What reads
 * the market's prices (a market order's worst price against the mid, its legs against the mark) is left to `describe`
 * and `execute`: the market may move between the prompt and the run, and no answer could change what fails here.
 */
export async function gateOrder(args: OrderArgs, ctx: ToolContext, deps: VenueDeps): Promise<void> {
  await buildOrder(args, venueEnv(args.network, ctx, deps))
}
