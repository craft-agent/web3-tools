import type { z } from "zod"
import { isoTimeMs } from "../time"
import type { LeveragePlan } from "./leverage.build"
import type { leverageOutput } from "./leverage.schema"
import { ACTION_VALIDITY_MS, CLOCK_SLACK_MS } from "./write.driver"
import type { VenueWriteResult } from "./write"

/** What a result says when a leverage change got no answer that could be read: setting it again sets the same. */
export const UNKNOWN_LEVERAGE_NOTE =
  "The venue gave no answer that could be read, so the leverage may or may not be set. Setting it again is harmless; read what is set with web3_hyperliquid_read (method account)."

/**
 * What a result says when a margin change got no answer that could be read: it may still be taken until it expires,
 * the next margin change of this wallet is refused until the clocks' slack after that, and what to do.
 */
export function unknownMarginNote(expiresAt: string, holdsUntil: string): string {
  return `The venue gave no answer that could be read, so the margin may or may not have moved, and it may still be taken until ${expiresAt}. The next margin change of this wallet on this network is refused until ${holdsUntil}, so that the margin never moves twice. Read the position's margin with web3_hyperliquid_read (method account) before deciding.`
}

/** The part of the result that comes from the venue's answer. */
export type LeverageOutcome = Pick<z.output<typeof leverageOutput>, "outcome" | "expires_at" | "note">

/**
 * What a change came to, from the venue's answer: `confirmed` for a bare ok, which is all the venue says of a change
 * it takes, and `unknown`, with a note that says what to do, for anything else. The venue's refusal is thrown by the
 * driver and never gets here. `expires_at` is when the signed action stops being valid, from the row's nonce.
 */
export function leverageOutcomeOf({ change }: LeveragePlan, { row, answer }: VenueWriteResult): LeverageOutcome {
  const expiresAt = Number(row.nonce) + ACTION_VALIDITY_MS
  const expires_at = isoTimeMs(expiresAt)
  if (answer?.kind === "done") return { outcome: "confirmed", expires_at, note: null }
  const note =
    change.kind === "margin"
      ? unknownMarginNote(expires_at, isoTimeMs(expiresAt + CLOCK_SLACK_MS))
      : UNKNOWN_LEVERAGE_NOTE
  return { outcome: "unknown", expires_at, note }
}
