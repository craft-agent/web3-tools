import type { z } from "zod"
import type { MovePlan } from "./move.plan"
import type { moveOutput } from "./move.schema"
import type { VenueWriteResult } from "./write"

/**
 * What a result says when a move got no answer that could be read: it may have been taken, what shows whether it was,
 * and that the wallet's next move on the network is signed so that at most one of the two is taken.
 */
export const UNKNOWN_MOVE_NOTE =
  "The venue gave no answer that could be read, so the move may or may not have been taken. The account's ledger (web3_hyperliquid_read, method ledger) and its balances (method account) show whether it was; read them before moving again. This wallet's next move on this network is signed so that at most one of the two can be taken, so repeating the move does not move the funds twice."

/** The part of the result that comes from the venue's answer. */
export type MoveOutcome = Pick<z.output<typeof moveOutput>, "outcome" | "arrives" | "note">

/**
 * What a move came to, from the venue's answer: `confirmed` for a bare ok, which is all the venue says of a move it
 * takes, and `unknown`, with a note that says what to do, for anything else. The venue's refusal is thrown by the
 * driver and never gets here. `arrives` is a withdrawal's amount less the fee read when it was built.
 */
export function moveOutcomeOf({ move }: MovePlan, { answer }: VenueWriteResult): MoveOutcome {
  const arrives = move.kind === "withdraw" ? move.arrives : null
  if (answer?.kind === "done") return { outcome: "confirmed", arrives, note: null }
  return { outcome: "unknown", arrives, note: UNKNOWN_MOVE_NOTE }
}
