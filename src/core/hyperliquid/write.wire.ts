import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { isL1Action, l1ActionWire, type VenueAction } from "./action"
import { userSignedAction } from "./action.user"
import { withoutCloids } from "./order.cloid"

/** The nonce a user-signed action's wire holds while it is compared or pinned: the real one is taken when it is signed. */
const UNSIGNED_NONCE = 0

/**
 * The wire of a planned action as a string, which is what is signed and so what must not change between approval and
 * run. An L1 action carries no nonce on its wire, and the client order ids of an order action come with the nonce, so
 * they are left out. A user-signed action's wire holds its nonce (`time`, `nonce`), which is replaced by a fixed
 * placeholder: the nonce is taken when the action is signed.
 */
export function plannedWire(action: VenueAction, network: HyperliquidNetworkKey): string {
  const wire = isL1Action(action)
    ? l1ActionWire(withoutCloids(action))
    : userSignedAction(action, UNSIGNED_NONCE, network).wire
  return JSON.stringify(wire)
}
