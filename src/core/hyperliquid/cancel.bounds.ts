import type { CallMeasure, ToolBounds, ToolContext } from "../tool"
import { PATH_SEPARATOR } from "../write/bounds"
import { buildCancel } from "./cancel.build"
import type { CancelArgs } from "./cancel.schema"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/** What a grant over `web3_hyperliquid_cancel` can limit beyond its targets, rate and expiry. */
export const CANCEL_BOUNDS: ToolBounds = {
  market: {
    kind: "prefix",
    separator: PATH_SEPARATOR,
    description:
      "The markets a cancel may be on, by path, case as the venue writes it: <network> for a whole network, <network>/perp for every perp of the venue's own dex or <network>/perp/<coin> for one, <network>/dex/<dex name> for every perp of a builder dex or <network>/dex/<dex name>/<coin without the dex prefix> for one, <network>/spot for every spot pair or <network>/spot/@<pair index> for one.",
  },
}

/** This cancel's value for each bound of `CANCEL_BOUNDS`: its market's path, which needs the venue's listing to find. */
export async function measureCancel(args: CancelArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallMeasure> {
  const { path } = await buildCancel(args, venueEnv(args.network, ctx, deps))
  return { market: path }
}
