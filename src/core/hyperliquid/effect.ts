import type { OrderLeg, VenueAction } from "./action"
import { isPerpAsset } from "./assets"

/** What an action does to the account's exposure: it can only lower it, or it may add to it. */
export type Effect = "reduce" | "increase"

/** What `effectOf` reads of an action: its kind, and for an order action the asset and reduce-only flag of each order. */
type EffectInput = Pick<VenueAction, "type"> & { orders?: readonly Pick<OrderLeg, "asset" | "reduceOnly">[] }

/**
 * The effect of a venue action. A cancel, by id or by client id, only lowers exposure; so does an order action whose
 * orders are all reduce-only on a perp. Anything else, a spot order included (nothing bounds what it buys by what is
 * held) and any action this does not know, is taken to increase it, so a kind added later is never shown as the
 * safer one by default.
 */
export function effectOf(action: EffectInput): Effect {
  if (action.type === "cancel" || action.type === "cancelByCloid") return "reduce"
  const { orders } = action
  const reduces =
    action.type === "order" &&
    orders !== undefined &&
    orders.length > 0 &&
    orders.every((order) => order.reduceOnly && isPerpAsset(order.asset))
  return reduces ? "reduce" : "increase"
}
