import type { CancelPlan } from "./cancel.build"
import type { CancelledOrder } from "./cancel.schema"
import type { VenueOutcome } from "./write.driver"
import type { VenueWriteResult } from "./write"

/** What a result says when the venue gave no answer that could be read to match the orders named. */
export const UNKNOWN_NOTE =
  "The venue gave no answer that could be read, so each order may or may not be canceled. Read the orders' state with web3_hyperliquid_read (method orders); canceling again is harmless."

/** What a result says when the venue took the action and canceled none of the orders. */
export const NONE_CANCELED_NOTE = "None of the orders was canceled: each came back as an error."

/** The part of the result that comes from the venue's answer: how it stands, what became of each order, and what to do. */
export type CancelOutcome = { outcome: VenueOutcome; orders: CancelledOrder[]; note: string | null }

/**
 * What became of each order named, from the venue's answer, in the order the ids were given. The venue answers one
 * status for each order; an answer that is not a list of cancel statuses of the length of the ids cannot be matched
 * to them, so it is read as no answer: every order `unknown`, whatever the ledger row says (it may already be
 * settled `confirmed`, since the row records that the venue took the action, which a row cannot take back).
 */
export function cancelOutcomeOf({ keys }: CancelPlan, { outcome, answer }: VenueWriteResult): CancelOutcome {
  const named = (status: CancelledOrder["status"], error: string | null) => (id: number | string) => ({
    oid: typeof id === "number" ? id : null,
    cloid: typeof id === "string" ? id : null,
    status,
    error,
  })
  const statuses = answer?.kind === "cancel" && answer.statuses.length === keys.ids.length ? answer.statuses : undefined
  if (statuses === undefined) {
    return { outcome: "unknown", orders: keys.ids.map(named("unknown", null)), note: UNKNOWN_NOTE }
  }
  const orders = keys.ids.map((id, place) => {
    const status = statuses[place]
    return status?.kind === "error" ? named("error", status.message)(id) : named("canceled", null)(id)
  })
  return { outcome, orders, note: outcome === "rejected" ? NONE_CANCELED_NOTE : null }
}
