import { z } from "zod"
import type { FakeHttpAnswer } from "../http/testing"
import type { FakeAccount } from "./testing.account"
import {
  checkOrder,
  crosses,
  listingOf,
  placeMain,
  placementProblem,
  reduceProblem,
  UNKNOWN_ASSET,
  wireOrder,
} from "./testing.exchange.order"
import type { FakeNetworkState } from "./testing.state"

/** What the venue says of a modify of an order it does not hold open: it was never placed, is canceled, or is filled. */
export const CANNOT_MODIFY = "Cannot modify canceled or filled order."

const modifyAction = z.looseObject({
  modifies: z.array(z.looseObject({ oid: z.union([z.number().int(), z.string()]), order: wireOrder })).min(1),
})

type WireModify = z.output<typeof modifyAction>["modifies"][number]

/** The modifies of a `batchModify` action as the venue reads them; `undefined` when it cannot. */
export function readModifies(action: Record<string, unknown>): WireModify[] | undefined {
  const parsed = modifyAction.safeParse(action)
  return parsed.success ? parsed.data.modifies : undefined
}

/** Whether the account holds the order `key` (its id or client order id) open. */
function isOpen(account: FakeAccount, key: number | string): boolean {
  const answer = account.orderStatusAnswer(key) as { status: string; order?: { status: string } }
  return answer.status === "order" && answer.order?.status === "open"
}

/**
 * One modify the way the venue takes it: an order that is not open is refused as that order's status; the new order
 * is judged on its own (its tick, its size, its value unless reduce-only, a reduce-only order against the position,
 * a post-only order against the mid) before anything changes, so a refused modify leaves the old order as it was. An
 * accepted one removes the old order from the open orders, as canceled, and places the new one as an order of its own:
 * it rests with a new id and its client order id, or fills at the mid when it now crosses.
 */
function modifyOne(state: FakeNetworkState, account: FakeAccount, { oid, order }: WireModify, now: number): unknown {
  const listing = listingOf(state, order.a)
  if (!listing) return { error: UNKNOWN_ASSET }
  if (!isOpen(account, oid)) return { error: CANNOT_MODIFY }
  const problem =
    checkOrder(order, listing) ??
    reduceProblem(order, account.positionSize(listing.coin), crosses(order, listing.mid)) ??
    placementProblem(order, listing.mid)
  if (problem !== undefined) return { error: problem }
  account.cancelOpenOrder(
    (open) => (typeof oid === "number" ? open.oid === oid : open.cloid?.toLowerCase() === oid.toLowerCase()),
    now,
  )
  const placed = placeMain(account, order, [], listing, now)
  return "error" in placed ? { error: placed.error } : placed.status
}

/** The venue's answer to a `batchModify`: one status for each modify, as the statuses of an order action. */
export function modifyOrders(
  state: FakeNetworkState,
  account: FakeAccount,
  modifies: WireModify[],
  now: number,
): FakeHttpAnswer {
  const statuses = modifies.map((modify) => modifyOne(state, account, modify, now))
  return { json: { status: "ok", response: { type: "order", data: { statuses } } } }
}
