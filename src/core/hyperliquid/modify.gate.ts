import type { ToolContext } from "../tool"
import { buildModify } from "./modify.build"
import type { ModifyArgs } from "./modify.schema"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/**
 * Every refusal that needs no answer from the person, before anyone is asked: not exactly one of `oid` and `cloid`, a
 * sender with no key here, the network, a market the venue does not list or has delisted, a spot ticker that is not one
 * exact match, a size or a price off its step, an order that is not there, not open, on another market or not a plain
 * limit order, a new order equal to the old one and one worth under 10 unless it is reduce-only. Nothing is signed or
 * posted. The order is read from the venue to tell, and it may change before the run, which the run checks again.
 */
export async function gateModify(args: ModifyArgs, ctx: ToolContext, deps: VenueDeps): Promise<void> {
  await buildModify(args, venueEnv(args.network, ctx, deps))
}
