import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { sameIdentifier } from "../ledger/rows"
import type { Ledger, LedgerChange, LedgerRow } from "../ledger/store"
import { signVenueAction, type SignedVenueAction } from "../signer/sign.hyperliquid"
import { settleQuietly, type SignedWrite, type WriteDriver } from "../write/pipeline"
import { quotedText } from "../write/quote"
import type { WriteEnv, WritePlan } from "../write/types"
import { l1ActionWire, type L1Action } from "./action"
import { noneTookEffect, parseExchangeAnswer, type ExchangeAnswer } from "./exchange.answer"
import type { Venue } from "./venue"

/** How long after its nonce an L1 action is taken, in milliseconds: the venue refuses it past `expiresAfter`. */
export const ACTION_VALIDITY_MS = 60_000

const NOT_TAKEN_NOTE = "The venue did not take up the request."
const REFUSED_NOTE = "The venue refused the action."
const NO_EFFECT_NOTE = "None of the action's orders took effect."

/** What a venue write signs and records: who signs, what the ledger holds of it, the network and the action. */
export type VenuePlan = WritePlan & { network: HyperliquidNetworkKey; action: L1Action }

/** What a venue write reaches the venue and the wallets through: the venue of one network, and the call's runtime and state directory. */
export type VenueEnv = WriteEnv & { venue: Venue }

/** How a posted action stands: the venue took it (`confirmed`), refused it or took none of its orders (`rejected`), or said nothing readable (`unknown`). */
export const VENUE_OUTCOMES = ["confirmed", "rejected", "unknown"] as const

/** One of the {@link VENUE_OUTCOMES}. */
export type VenueOutcome = (typeof VENUE_OUTCOMES)[number]

/**
 * What the driver learns of the action it posted, for `runVenueWrite` to report: the outcome and the venue's answer
 * as far as it was read, and the row as the ledger holds it once settled (`undefined` while nothing settled it).
 */
export type Posted = { row: LedgerRow | undefined; outcome: VenueOutcome; answer: ExchangeAnswer | null }

/** The wire of a plan's action as a string, which is what is signed and so what must not change between approval and run. */
function wireOf({ action }: VenuePlan): string {
  return JSON.stringify(l1ActionWire(action))
}

/**
 * The nonce the next action of `sender` on `chain` takes at the least: one above the highest nonce of any row of
 * this sender on this network, whatever its outcome, since the venue takes no nonce twice; `undefined` with no row.
 */
function nonceFloor(ledger: Ledger, chain: string, sender: string): number | undefined {
  let highest: number | undefined
  for (const row of ledger.rows) {
    const isOwn = row.family === "hyperliquid" && row.chain === chain && sameIdentifier(row.family, row.sender, sender)
    if (isOwn && row.nonce !== null) highest = Math.max(highest ?? 0, Number(row.nonce))
  }
  return highest === undefined ? undefined : highest + 1
}

async function settle(ledger: Ledger, row: LedgerRow, change: LedgerChange, posted: Posted): Promise<void> {
  await settleQuietly(ledger, row.id, change)
  posted.row = ledger.rows.find((entry) => entry.id === row.id) ?? row
}

function refusedError(venue: Venue, row: LedgerRow, sentence: string): ToolError {
  const reason = quotedText(sentence)
  return new ToolError(
    "upstream_error",
    `${venue.network.name} refused the action: ${reason === "" ? "it gave no reason" : reason}. Nothing changed.`,
    { details: { ledger_row: row.id } },
  )
}

/**
 * Posts the signed action, whose row is already in the ledger, once. A request the venue did not take up (HTTP 4xx)
 * and an answer of `err` settle the row `rejected` and are returned as the error to throw. An answer that lists
 * statuses settles it `confirmed`, or `rejected` when every status is an error. Anything else (a 5xx, a time out,
 * a failed connection, a body that is not an answer this reads, a cancellation) leaves it `unknown`, since the action
 * may have been taken. Never throws.
 */
async function broadcast(
  ledger: Ledger,
  env: VenueEnv,
  row: LedgerRow,
  signed: SignedVenueAction,
  posted: Posted,
): Promise<ToolError | undefined> {
  let post
  try {
    post = await env.venue.exchange(signed)
  } catch {
    return undefined
  }
  if (post.kind === "not_taken") {
    await settle(ledger, row, { outcome: "rejected", note: NOT_TAKEN_NOTE }, posted)
    posted.outcome = "rejected"
    return post.error
  }
  if (post.kind === "unknown") return undefined
  const answer = parseExchangeAnswer(post.json)
  if (answer === undefined) return undefined
  if (answer.kind === "refused") {
    await settle(ledger, row, { outcome: "rejected", note: REFUSED_NOTE }, posted)
    posted.outcome = "rejected"
    return refusedError(env.venue, row, answer.sentence)
  }
  const outcome = noneTookEffect(answer) ? "rejected" : "confirmed"
  await settle(ledger, row, outcome === "rejected" ? { outcome, note: NO_EFFECT_NOTE } : { outcome }, posted)
  posted.outcome = outcome
  posted.answer = answer
  return undefined
}

/**
 * Takes the nonce, the time in milliseconds or `floor` when the clock has not passed it, and signs the action with
 * an expiry a minute after it. A call cancelled by now signs nothing.
 */
async function signAction(
  env: VenueEnv,
  plan: VenuePlan,
  floor: number | undefined,
  posted: Posted,
): Promise<SignedWrite> {
  const { venue, runtime, stateDir } = env
  if (plan.network !== venue.network.key) {
    throw new ToolError("internal_error", `A plan for ${plan.network} was given the venue of ${venue.network.key}.`)
  }
  venue.throwIfAborted()
  const nonce = Math.max(venue.now(), floor ?? 0)
  const signed = await signVenueAction(
    plan.sender,
    { network: plan.network, nonce, expiresAfter: nonce + ACTION_VALIDITY_MS, action: plan.action },
    runtime,
    stateDir,
  )
  return {
    hash: signed.hash,
    nonce: String(nonce),
    last_valid_height: null,
    broadcast: (ledger, row) => broadcast(ledger, env, row, signed, posted),
  }
}

/**
 * The locked path of an action posted to the venue on `env`'s network. Its `Open` is the nonce floor. Nothing is
 * held back yet and no open row is settled: an `unknown` row stays so, and `resolveOpenRows` is where a later layer
 * reads the sender's open rows (`ledger.open`) to hold an order until the earlier one is answered. The cap of
 * `sends_per_hour` is not checked, since no venue action moves funds. `posted` receives what the post came to.
 */
export function venueDriver(env: VenueEnv, posted: Posted): WriteDriver<VenuePlan, number | undefined> {
  const chain = env.venue.network.key
  return {
    family: "hyperliquid",
    chain,
    capped: false,
    resolveOpenRows: async (ledger, sender) => nonceFloor(ledger, chain, sender),
    isSamePlan: (confirmed, rebuilt) =>
      confirmed.network === rebuilt.network &&
      sameIdentifier("hyperliquid", confirmed.sender.address, rebuilt.sender.address) &&
      wireOf(confirmed) === wireOf(rebuilt),
    sign: (plan, floor) => signAction(env, plan, floor, posted),
  }
}
