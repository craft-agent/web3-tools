import type { ToolContext } from "../tool"
import { buildReduce } from "./reduce.build"
import type { ReduceArgs } from "./reduce.schema"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/**
 * Every refusal that needs no answer from the person and no price of the market, before anyone is asked: an argument
 * that does not go with the kind, a sender with no key here, the network, a market the venue does not list, a spot
 * pair or a delisted perp, a size or a price off its step, two equal triggers, and a position that is not there, is on
 * the other side or does not fit the size. Nothing is signed or posted. What reads the market's prices (a close's worst
 * price against the mid, the legs against the mark) is left to `describe` and `execute`: the market may move between
 * the prompt and the run, and no answer could change what fails here.
 */
export async function gateReduce(args: ReduceArgs, ctx: ToolContext, deps: VenueDeps): Promise<void> {
  await buildReduce(args, venueEnv(args.network, ctx, deps))
}
