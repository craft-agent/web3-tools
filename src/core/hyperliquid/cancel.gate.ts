import type { ToolContext } from "../tool"
import { buildCancel } from "./cancel.build"
import type { CancelArgs } from "./cancel.schema"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/**
 * Every refusal that needs no answer from the person, before anyone is asked: the ids' shape, a sender with no key
 * here, the network, and a market the venue does not list or a spot ticker that is not one exact match. Nothing is
 * signed or posted. A cancel is held by nothing: an earlier one that got no answer, or any other row of the
 * ledger, never stops it, and it is outside `sends_per_hour`.
 */
export async function gateCancel(args: CancelArgs, ctx: ToolContext, deps: VenueDeps): Promise<void> {
  await buildCancel(args, venueEnv(args.network, ctx, deps))
}
