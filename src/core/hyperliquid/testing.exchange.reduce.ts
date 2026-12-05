import type { FakeHttpAnswer } from "../http/testing"
import type { FakeAccount } from "./testing.account"
import {
  checkOrder,
  legInput,
  listingOf,
  NOT_PLACED,
  UNKNOWN_ASSET,
  WOULD_INCREASE,
  type WireOrder,
} from "./testing.exchange.order"
import type { FakeNetworkState } from "./testing.state"
import { decimalOf } from "./venue.decimal"

/** Whether a leg trades against the position of signed size `size`: a buy against a short, a sell against a long. */
function opposes(leg: WireOrder, size: string): boolean {
  const held = decimalOf(size).units
  return held !== 0n && leg.b === held < 0n
}

/**
 * The venue's answer to an order action of the grouping `positionTpsl`: trigger orders that belong to the position
 * held, none of which is a main order. The venue refuses a leg of its own that does not trade against the position
 * (none held, or the same side), as the order's status; every leg of an accepted action answers `waitingForTrigger`
 * and rests among the open orders as a trigger order of the position. A leg refused takes the others with it.
 */
export function placePositionTpsl(
  state: FakeNetworkState,
  account: FakeAccount,
  legs: WireOrder[],
  now: number,
): FakeHttpAnswer {
  const answer = (statuses: unknown[]): FakeHttpAnswer => ({
    json: { status: "ok", response: { type: "order", data: { statuses } } },
  })
  const [first] = legs
  const listing = first && listingOf(state, first.a)
  if (!listing) return answer(legs.map(() => ({ error: UNKNOWN_ASSET })))
  const held = account.positionSize(listing.coin)
  const problems = legs.map((leg) => checkOrder(leg, listing) ?? (opposes(leg, held) ? undefined : WOULD_INCREASE))
  if (problems.some((problem) => problem !== undefined)) {
    return answer(problems.map((problem) => ({ error: problem ?? NOT_PLACED })))
  }
  for (const leg of legs) account.placeOrder(legInput(leg, listing.coin, true), "open", now)
  return answer(legs.map(() => "waitingForTrigger"))
}
