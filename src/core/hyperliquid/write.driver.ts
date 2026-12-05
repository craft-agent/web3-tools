import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { sameIdentifier } from "../ledger/rows"
import type { Ledger, LedgerChange, LedgerRow } from "../ledger/store"
import { signVenueAction, type SignedVenueAction } from "../signer/sign.hyperliquid"
import { isoTimeMs } from "../time"
import { settleQuietly, type SignedWrite, type WriteDriver } from "../write/pipeline"
import { quotedText } from "../write/quote"
import type { WriteEnv, WritePlan } from "../write/types"
import { isL1Action, type VenueAction } from "./action"
import { noneTookEffect, parseExchangeAnswer, type ExchangeAnswer } from "./exchange.answer"
import { carriesCloids, CLOID_LEDGER_KINDS, cloidOf, withCloids } from "./order.cloid"
import { lookUpOrder } from "./order.lookup"
import type { Venue } from "./venue"
import { NONCE_WINDOW_MS, resolveHeldMoves, settleSuperseded } from "./write.moves"
import { plannedWire } from "./write.wire"

/** How long after its nonce an L1 action is taken, in milliseconds: the venue refuses it past `expiresAfter`. */
export const ACTION_VALIDITY_MS = 60_000

/** How much later than an action's expiry, in milliseconds, an order the venue does not know is taken to be gone for good: the clocks of the venue and of this machine may differ. */
export const CLOCK_SLACK_MS = 30_000

const NOT_TAKEN_NOTE = "The venue did not take up the request."
const REFUSED_NOTE = "The venue refused the action."
const NO_EFFECT_NOTE = "None of the action's orders took effect."
const GONE_NOTE = "The venue does not know the order and it has expired, so it can no longer be taken."

/**
 * What holds a write back, which is what an earlier action of the sender that got no answer does to it: nothing (`none`,
 * a cancel's and a leverage change's case); an earlier order, reduce or modify, whose client order ids settle it by
 * lookup (`orders`); or an earlier row of one of the named `kinds`, which has no id to look up and so holds the write
 * until its time has passed (`kinds`, a margin change's case); or an earlier move (a withdrawal, a send or a transfer),
 * which a user-signed action has no expiry or id to settle by, so the next move takes its nonce over unless the venue's
 * ledger shows it (`moves`; `capped` is whether the write counts in `sends_per_hour`, as a withdrawal and a send do).
 */
export type Hold =
  { by: "none" } | { by: "orders" } | { by: "kinds"; kinds: readonly string[] } | { by: "moves"; capped: boolean }

/** A write that nothing holds back. */
export const NOT_HELD: Hold = { by: "none" }

/** A write that an unanswered order, reduce or modify holds back. */
export const HELD_BY_ORDERS: Hold = { by: "orders" }

/** What a venue write signs and records: who signs, what the ledger holds of it, the network and the action. */
export type VenuePlan = WritePlan & { network: HyperliquidNetworkKey; action: VenueAction }

/**
 * What resolving a sender's open rows leaves for signing: the least nonce the next action takes (`floor`), and, for a
 * move that an unanswered one holds, the nonce of that one, which the next move is signed with instead of a fresh one.
 */
type VenueOpen = {
  floor: number | undefined
  takeOver: number | undefined
  /** The row of the hash, when the ledger has seen it: a hash the ledger has seen is never posted again. */
  seen: (hash: string) => LedgerRow | undefined
}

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

/** The time, in milliseconds, after which an L1 action signed with `nonce` can no longer be taken: its expiry and the clocks' slack have passed. */
function goneAfter(nonce: number): number {
  return nonce + ACTION_VALIDITY_MS + CLOCK_SLACK_MS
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

/**
 * Settles, oldest first, each open row of `sender` on `chain` whose action carries client order ids (an order, a
 * reduce, a modify) by looking its first client order id up at the venue: found, the row is `confirmed`; not found
 * after its expiry and the clocks' slack, it can no longer be taken and the row is `rejected`; not found before that,
 * the write is `stale` and nothing is sent, since a second order sent now could fill beside the first. A lookup that
 * fails is thrown. Rows of other kinds (a cancel) are left as they are.
 */
async function resolveHeldRows(ledger: Ledger, venue: Venue, chain: string, sender: string): Promise<void> {
  for (const row of ledger.open("hyperliquid", chain, sender)) {
    if (!CLOID_LEDGER_KINDS.includes(row.kind)) continue
    if (row.nonce === null) {
      throw new ToolError(
        "internal_error",
        `The ledger row ${row.id} is an order with no nonce, which its ids come from.`,
      )
    }
    const nonce = Number(row.nonce)
    if ((await lookUpOrder(venue, row.sender, cloidOf(row.sender, nonce, 0))) !== null) {
      await ledger.settle(row.id, { outcome: "confirmed" })
      continue
    }
    const retryAfter = goneAfter(nonce)
    if (venue.now() <= retryAfter) {
      const time = isoTimeMs(retryAfter)
      throw new ToolError(
        "stale",
        `An earlier order of this wallet on ${venue.network.name} (hash ${row.hash}) got no answer and the venue does not list it yet, and it can still be taken until it expires. Nothing was posted, since a second order could fill beside it; try again after ${time}.`,
        { details: { ledger_row: row.id, hash: row.hash, try_again_after: time } },
      )
    }
    await ledger.settle(row.id, { outcome: "rejected", note: GONE_NOTE })
  }
}

/**
 * Refuses the write as `stale` while an open row of `sender` on `chain` of one of `kinds` can still be taken: until its
 * nonce, the action's validity and the clocks' slack have passed, which is when the venue could no longer take it.
 * Such a row has no id to look up, so it is never settled here: past that time it stays as it is, holding nothing.
 */
function holdByKinds(ledger: Ledger, venue: Venue, chain: string, sender: string, kinds: readonly string[]): void {
  for (const row of ledger.open("hyperliquid", chain, sender)) {
    if (!kinds.includes(row.kind)) continue
    if (row.nonce === null) {
      throw new ToolError("internal_error", `The ledger row ${row.id} is a ${row.kind} change with no nonce.`)
    }
    const retryAfter = goneAfter(Number(row.nonce))
    if (venue.now() <= retryAfter) {
      const time = isoTimeMs(retryAfter)
      throw new ToolError(
        "stale",
        `An earlier ${row.kind} change of this wallet on ${venue.network.name} (hash ${row.hash}) got no answer, and it can still be taken until it expires. Nothing was posted, since a second change could move it twice; try again after ${time}.`,
        { details: { ledger_row: row.id, hash: row.hash, try_again_after: time } },
      )
    }
  }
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
 * may have been taken. A move signed with the nonce of an earlier one that the venue then takes settles that one, and any
 * other with the same nonce, `rejected` (`takenOver`). Never throws.
 */
async function broadcast(
  ledger: Ledger,
  env: VenueEnv,
  row: LedgerRow,
  signed: SignedVenueAction,
  posted: Posted,
  takenOver: boolean,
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
  if (outcome === "confirmed" && takenOver) await settleSuperseded(ledger, row)
  return undefined
}

/**
 * Takes the nonce, which is `takeOver` when a move holds on to one, else the time in milliseconds or `floor` when the
 * clock has not passed it. An L1 action is signed with an expiry a minute after it, each order of an order action with
 * the client order id its place and the nonce give; a user-signed one has no expiry. A call cancelled by now signs
 * nothing.
 */
async function signAction(
  env: VenueEnv,
  plan: VenuePlan,
  { floor, takeOver, seen }: VenueOpen,
  posted: Posted,
): Promise<SignedWrite> {
  const { venue, runtime, stateDir } = env
  if (plan.network !== venue.network.key) {
    throw new ToolError("internal_error", `A plan for ${plan.network} was given the venue of ${venue.network.key}.`)
  }
  venue.throwIfAborted()
  const nonce = takeOver ?? Math.max(venue.now(), floor ?? 0)
  const { action } = plan
  const signed = await signVenueAction(
    plan.sender,
    isL1Action(action)
      ? {
          network: plan.network,
          nonce,
          expiresAfter: nonce + ACTION_VALIDITY_MS,
          action: carriesCloids(action) ? withCloids(action, plan.sender.address, nonce) : action,
        }
      : { network: plan.network, nonce, action },
    runtime,
    stateDir,
  )
  const earlier = takeOver === undefined ? undefined : seen(signed.hash)
  if (earlier !== undefined) {
    const tryAgainAfter = isoTimeMs(Number(earlier.nonce) + NONCE_WINDOW_MS)
    throw new ToolError(
      "stale",
      `This is the very move an earlier call of this wallet on ${venue.network.name} signed and got no answer for (hash ${signed.hash}). Nothing was posted, since a hash the ledger has seen is never posted again. Read the account's ledger and balances with web3_hyperliquid_read (methods ledger and account) to see whether it was taken. The same move can be made again after ${tryAgainAfter}, when the earlier one can no longer be taken.`,
      { details: { ledger_row: earlier.id, hash: signed.hash, try_again_after: tryAgainAfter } },
    )
  }
  return {
    hash: signed.hash,
    nonce: String(nonce),
    last_valid_height: null,
    broadcast: (ledger, row) => broadcast(ledger, env, row, signed, posted, takeOver !== undefined),
  }
}

/**
 * The locked path of an action posted to the venue on `env`'s network. Its `Open` is the nonce floor. What `hold` says
 * holds the write back is settled first: a write held by orders (an order) settles the sender's open order rows, or is
 * refused while one cannot be told (see `resolveHeldRows`); one held by kinds (a margin change) is refused while a
 * row of those kinds can still be taken (see `holdByKinds`); one that is not held (a cancel) looks nothing up and
 * settles nothing, so an `unknown` row stays so; one held by moves (a withdrawal, a send, a transfer) settles the
 * sender's open move rows as far as it can be told and signs with the nonce of the lowest that stays open (see
 * `resolveHeldMoves`). The cap of `sends_per_hour` is checked only for a write held by moves that says it counts,
 * since only a withdrawal and a send move funds out of the account. `posted` receives what the post came to.
 */
export function venueDriver(env: VenueEnv, posted: Posted, hold: Hold): WriteDriver<VenuePlan, VenueOpen> {
  const chain = env.venue.network.key
  return {
    family: "hyperliquid",
    chain,
    capped: hold.by === "moves" && hold.capped,
    resolveOpenRows: async (ledger, sender) => {
      if (hold.by === "orders") await resolveHeldRows(ledger, env.venue, chain, sender)
      if (hold.by === "kinds") holdByKinds(ledger, env.venue, chain, sender, hold.kinds)
      const takeOver = hold.by === "moves" ? await resolveHeldMoves(ledger, env.venue, chain, sender) : undefined
      return { floor: nonceFloor(ledger, chain, sender), takeOver, seen: (hash) => ledger.find(hash) }
    },
    isSamePlan: (confirmed, rebuilt) =>
      confirmed.network === rebuilt.network &&
      sameIdentifier("hyperliquid", confirmed.sender.address, rebuilt.sender.address) &&
      plannedWire(confirmed.action, confirmed.network) === plannedWire(rebuilt.action, rebuilt.network),
    sign: (plan, open) => signAction(env, plan, open, posted),
  }
}
