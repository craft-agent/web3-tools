import type { OrderLeg, VenueAction } from "./action"
import { isPerpAsset } from "./assets"

/** What an action does to the account's exposure: it can only lower it, or it may add to it. */
export type Effect = "reduce" | "increase"

/** What `effectOf` reads of an order: its asset and reduce-only flag. */
type EffectOrder = Pick<OrderLeg, "asset" | "reduceOnly">

/** What `effectOf` reads of an action: its kind, and for an order action or a modify the asset and reduce-only flag of each order. */
type EffectInput = Pick<VenueAction, "type"> & {
  orders?: readonly EffectOrder[]
  modifies?: readonly { order: EffectOrder }[]
}

/** The orders an action places: an order action's, or the new order of each modify; `undefined` for any other action. */
function placedOrders(action: EffectInput): readonly EffectOrder[] | undefined {
  if (action.type === "order") return action.orders
  if (action.type === "batchModify") return action.modifies?.map(({ order }) => order)
  return undefined
}

/**
 * The effect of a venue action. A cancel, by id or by client id, only lowers exposure; so does an order action whose
 * orders are all reduce-only on a perp, and a modify whose new order is. Anything else, a spot order included (nothing
 * bounds what it buys by what is held) and any action this does not know, is taken to increase it, so a kind added
 * later is never shown as the safer one by default.
 */
export function effectOf(action: EffectInput): Effect {
  if (action.type === "cancel" || action.type === "cancelByCloid") return "reduce"
  const orders = placedOrders(action)
  const reduces =
    orders !== undefined && orders.length > 0 && orders.every((order) => order.reduceOnly && isPerpAsset(order.asset))
  return reduces ? "reduce" : "increase"
}
