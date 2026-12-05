import { ANSWER } from "./listing.shared"
import { orderStatusAnswer, type OrderRowAnswer } from "./venue.orders"
import type { Venue } from "./venue"

/**
 * The venue's `orderStatus` of the order that `address` placed, named by the venue's id (a number) or by the client
 * order id it was placed with (a string): the order and the status it stands in, or `null` when the venue knows none
 * (it never took it, or no longer keeps it). One request, never retried. A request that fails, an answer of another
 * shape and an answer for another order are thrown: none of them says that the order does not exist.
 */
export async function lookUpOrder(venue: Venue, address: string, key: number | string): Promise<OrderRowAnswer | null> {
  const answer = await venue.info(
    { type: "orderStatus", user: address.toLowerCase(), oid: key },
    orderStatusAnswer,
    ANSWER.orderStatus,
  )
  if (answer.status === "unknownOid") return null
  const { oid, cloid } = answer.order.order
  const same = typeof key === "number" ? oid === key : cloid?.toLowerCase() === key.toLowerCase()
  if (!same) throw venue.unexpected(ANSWER.orderStatus)
  return answer.order
}
