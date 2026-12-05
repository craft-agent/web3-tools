import type { VenueAction } from "./action"

/** What an action does to the account's exposure: it can only lower it, or it may add to it. */
export type Effect = "reduce" | "increase"

/**
 * The effect of a venue action. A cancel, by id or by client id, only lowers exposure; any action this does not know
 * is taken to increase it, so a kind added later is never shown as the safer one by default.
 */
export function effectOf(action: Pick<VenueAction, "type">): Effect {
  return action.type === "cancel" || action.type === "cancelByCloid" ? "reduce" : "increase"
}
