import type { ToolContext } from "../tool"
import { buildLeverage } from "./leverage.build"
import type { LeverageArgs } from "./leverage.schema"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/**
 * Every refusal that needs no answer from the person, before anyone is asked: an argument that does not go with the
 * kind, a sender with no key here, the network, a market the venue does not list, a spot pair or a delisted perp, a
 * leverage above the market's maximum or in cross on a market that is isolated only, and for margin an amount off its
 * decimals, a removal the market does not take and a position that is not there or not isolated. Nothing is signed or
 * posted.
 */
export async function gateLeverage(args: LeverageArgs, ctx: ToolContext, deps: VenueDeps): Promise<void> {
  await buildLeverage(args, venueEnv(args.network, ctx, deps))
}
