import { ANSWER } from "./listing.shared"
import { orderStatusAnswer, type OrderRowAnswer } from "./venue.orders"
import type { Venue } from "./venue"

/**
 * The venue's `orderStatus` of the order that `address` placed with the client order id `cloid`: the order and the
 * status it stands in, or `null` when the venue knows none (it never took it, or no longer keeps it). One request,
 * never retried. A request that fails, an answer of another shape and an answer for another order are thrown: none
 * of them says that the order does not exist.
 */
export async function lookUpOrder(venue: Venue, address: string, cloid: string): Promise<OrderRowAnswer | null> {
  const answer = await venue.info(
    { type: "orderStatus", user: address.toLowerCase(), oid: cloid },
    orderStatusAnswer,
    ANSWER.orderStatus,
  )
  if (answer.status === "unknownOid") return null
  if (answer.order.order.cloid?.toLowerCase() !== cloid.toLowerCase()) throw venue.unexpected(ANSWER.orderStatus)
  return answer.order
}
