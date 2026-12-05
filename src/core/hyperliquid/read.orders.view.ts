import { isoTimeMs } from "../time"
import { MAX_CHILDREN, type ChildOrderView, type OrderView } from "./read.orders.schema"
import { capped } from "./read.sort"
import { cutText } from "./text"
import type { ChildOrderAnswer, OrderAnswer, OrderRowAnswer } from "./venue.orders"

function childView(order: ChildOrderAnswer): ChildOrderView {
  return {
    coin: cutText(order.coin),
    side: order.side === "B" ? "buy" : "sell",
    type: cutText(order.orderType),
    tif: order.tif === null || order.tif === undefined ? null : cutText(order.tif),
    price: order.limitPx,
    size: order.sz,
    original_size: order.origSz,
    reduce_only: order.reduceOnly,
    trigger: order.isTrigger
      ? { price: order.triggerPx, condition: cutText(order.triggerCondition), position_tpsl: order.isPositionTpsl }
      : null,
    oid: order.oid,
    cloid: order.cloid ?? null,
    time: isoTimeMs(order.timestamp),
  }
}

/** An order as the result shows it: a trigger only for a trigger order, and at most {@link MAX_CHILDREN} child orders, the rest counted. */
export function orderView(order: OrderAnswer): OrderView {
  const { shown, omitted } = capped(order.children, MAX_CHILDREN)
  return { ...childView(order), children: shown.map(childView), children_omitted: omitted }
}

/** An order with the venue's word for its status and the time of that status. */
export function statusView(row: OrderRowAnswer): OrderView & { status: string; status_time: string } {
  return { ...orderView(row.order), status: cutText(row.status), status_time: isoTimeMs(row.statusTimestamp) }
}
