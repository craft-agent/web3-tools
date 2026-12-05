import type { BoundSpec } from "../tool"
import { PATH_SEPARATOR } from "../write/bounds"

/**
 * The `market` bound of a Hyperliquid write: the markets it may be on, by the path `marketPath` gives. `subject` is
 * the write as the description names it (`a cancel`, `an order`).
 */
export function marketBound(subject: string): BoundSpec {
  return {
    kind: "prefix",
    separator: PATH_SEPARATOR,
    description: `The markets ${subject} may be on, by path, case as the venue writes it: <network> for a whole network, <network>/perp for every perp of the venue's own dex or <network>/perp/<coin> for one, <network>/dex/<dex name> for every perp of a builder dex or <network>/dex/<dex name>/<coin without the dex prefix> for one, <network>/spot for every spot pair or <network>/spot/@<pair index> for one.`,
  }
}
