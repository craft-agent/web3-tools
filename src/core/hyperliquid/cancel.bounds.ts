import type { CallMeasure, ToolBounds, ToolContext } from "../tool"
import { buildCancel } from "./cancel.build"
import type { CancelArgs } from "./cancel.schema"
import { marketBound } from "./market.bound"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/** What a grant over `web3_hyperliquid_cancel` can limit beyond its targets, rate and expiry. */
export const CANCEL_BOUNDS: ToolBounds = { market: marketBound("a cancel") }

/** This cancel's value for each bound of `CANCEL_BOUNDS`: its market's path, which needs the venue's listing to find. */
export async function measureCancel(args: CancelArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallMeasure> {
  const { path } = await buildCancel(args, venueEnv(args.network, ctx, deps))
  return { market: path }
}
