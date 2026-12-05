import { settleLedgerRow } from "../ledger/store"
import { isoTimeMs } from "../time"
import type { WriteSender } from "../write/types"
import type { OrderStatus } from "./exchange.answer"
import type { OrderPlan } from "./order.build"
import { cloidOf } from "./order.cloid"
import { lookUpOrder } from "./order.lookup"
import { ORDER_UNKNOWN, type PlacedOrder } from "./order.schema"
import { cutText } from "./text"
import { ACTION_VALIDITY_MS, CLOCK_SLACK_MS, type VenueEnv, type VenueOutcome } from "./write.driver"
import type { VenueWriteResult } from "./write"

/** What a result says when the venue took the action and none of its orders took effect. */
export const NONE_TOOK_EFFECT_NOTE = "None of the orders took effect: each came back as an error."

/**
 * What a result says when the venue gave no answer that could be read and the lookup did not find the order: it may
 * still be taken until it expires, the next order is refused until the clocks' slack after that, and what to do.
 */
export function unknownNote(expiresAt: string, holdsUntil: string): string {
  return `The venue gave no answer that could be read, and it has no record of the order yet, so it may still be taken until ${expiresAt}. The next order of this wallet on this network is refused until ${holdsUntil}, so that two orders never fill side by side. Read what is open with web3_hyperliquid_read (method orders), and do not place the order again before then.`
}

/** The part of the result that comes from the venue's answer, or from the lookup that replaces it. */
export type OrderOutcome = { outcome: VenueOutcome; orders: PlacedOrder[]; expires_at: string; note: string | null }

/** An order of the action as the result names it: what it is and its client order id. */
type Slot = { leg: PlacedOrder["leg"]; cloid: string }

const NOTHING = { oid: null, filled_size: null, average_price: null, error: null } as const

/** One order of an answer the venue gave, in the result's words; `undefined` for a status an order never has. */
function answered(status: OrderStatus, { leg, cloid }: Slot): PlacedOrder | undefined {
  const order = { ...NOTHING, leg, cloid }
  switch (status.kind) {
    case "resting":
      return { ...order, oid: status.oid, status: "resting" }
    case "filled":
      return { ...order, oid: status.oid, status: "filled", filled_size: status.totalSz, average_price: status.avgPx }
    case "waitingForTrigger":
      return { ...order, status: "waiting_for_trigger" }
    case "waitingForFill":
      return { ...order, status: "waiting_for_fill" }
    case "error":
      return { ...order, status: "error", error: status.message }
    case "success":
      return undefined
  }
}

/** The order the venue knows by `cloid`; one that cannot be looked up reads as one not found, since each is asked once. */
async function foundOrder(env: VenueEnv, address: string, { cloid }: Slot) {
  try {
    return await lookUpOrder(env.venue, address, cloid)
  } catch {
    return null
  }
}

/**
 * What became of each order after no answer could be read: each client order id is looked up once, the order itself
 * first. When the order is found the venue took the action, so its row is settled `confirmed` (a row already settled
 * stays as it is) and each order reports the venue's word for it, `unknown` for one it does not know. When it is not
 * found, or the lookup fails, nothing is known: every order is `unknown`. Nothing here throws, and the action is
 * never posted again.
 */
async function lookedUp(
  { sender }: Placed,
  { row }: VenueWriteResult,
  env: VenueEnv,
  slots: Slot[],
): Promise<Pick<OrderOutcome, "outcome" | "orders">> {
  const unknown = ({ leg, cloid }: Slot): PlacedOrder => ({ ...NOTHING, leg, cloid, status: ORDER_UNKNOWN })
  const [first, ...others] = slots
  const main = first && (await foundOrder(env, sender.address, first))
  if (!main) return { outcome: "unknown", orders: slots.map(unknown) }
  if (row.outcome === "unknown") {
    await settleLedgerRow(env.stateDir, env.runtime.now, row.id, { outcome: "confirmed" }).catch(() => undefined)
  }
  const rest = await Promise.all(others.map((slot) => foundOrder(env, sender.address, slot)))
  const orders = [main, ...rest].map((found, place): PlacedOrder => {
    const slot = slots[place] as Slot
    return found ? { ...NOTHING, ...slot, oid: found.order.oid, status: cutText(found.status) } : unknown(slot)
  })
  return { outcome: "confirmed", orders }
}

/** The orders an action placed, as the result names them: who signed it, and what each order of the action is, in order. */
export type Placed = { sender: WriteSender; legs: readonly PlacedOrder["leg"][] }

/**
 * What an action that places orders came to, from the venue's answer. The venue answers one status per order of the
 * action, in order; an answer that is not a list of order statuses of that length cannot be matched to the orders, so
 * it is read as no answer and each order is looked up (see `lookedUp`), whatever the ledger row says. `outcome` is
 * `rejected`, with a note, when every order came back as an error, and `unknown`, with a note that gives the expiry,
 * when nothing could be learned. The ids come from the sender and the nonce of the row, so they are the ones that were
 * signed.
 */
export async function placedOutcomeOf(placed: Placed, result: VenueWriteResult, env: VenueEnv): Promise<OrderOutcome> {
  const nonce = Number(result.row.nonce)
  const slots = placed.legs.map((leg, place): Slot => ({ leg, cloid: cloidOf(placed.sender.address, nonce, place) }))
  const expiresAt = nonce + ACTION_VALIDITY_MS
  const expires_at = isoTimeMs(expiresAt)
  const statuses = result.answer?.kind === "order" ? result.answer.statuses : []
  const read =
    statuses.length === slots.length ? statuses.map((status, place) => answered(status, slots[place] as Slot)) : []
  if (read.length > 0 && read.every((order): order is PlacedOrder => order !== undefined)) {
    const note = result.outcome === "rejected" ? NONE_TOOK_EFFECT_NOTE : null
    return { outcome: result.outcome, orders: read, expires_at, note }
  }
  const found = await lookedUp(placed, result, env, slots)
  const note = found.outcome === "unknown" ? unknownNote(expires_at, isoTimeMs(expiresAt + CLOCK_SLACK_MS)) : null
  return { ...found, expires_at, note }
}

/** What an order came to: the venue's answer for the order and then for each of its legs (see {@link placedOutcomeOf}). */
export function orderOutcomeOf(plan: OrderPlan, result: VenueWriteResult, env: VenueEnv): Promise<OrderOutcome> {
  return placedOutcomeOf({ sender: plan.sender, legs: ["order", ...plan.legs.map(({ kind }) => kind)] }, result, env)
}
