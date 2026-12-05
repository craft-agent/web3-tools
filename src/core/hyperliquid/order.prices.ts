import { compareDecimals, formatExact, multiply, type Decimal } from "./decimal"
import type { OrderPlan } from "./order.build"
import { checkTriggerSide } from "./order.legs"
import { refusal } from "./order.refusal"
import { decimalOf } from "./venue.decimal"

/** The farthest a market order's worst price may lie from the mid: 5%, the tools' own limit against a slipped digit (the venue publishes none). */
const BUY_BAND: Decimal = { units: 105n, scale: 2 }
const SELL_BAND: Decimal = { units: 95n, scale: 2 }

/**
 * Refuses a worst price that lies on the side of the mid where it could not fill, or more than 5% beyond it: a buy's
 * from the mid up to 105% of it, a sell's from 95% of it up to the mid. The message gives the valid range.
 */
export function checkBand({ side, price }: Pick<OrderPlan, "side" | "price">, mid: Decimal): void {
  const worst = decimalOf(price)
  const shown = `${side === "buy" ? "A buy's" : "A sell's"} worst price ${price}`
  const far = formatExact(multiply(mid, side === "buy" ? BUY_BAND : SELL_BAND))
  const midText = formatExact(mid)
  const order = compareDecimals(worst, mid)
  if (side === "buy") {
    if (order < 0) {
      throw refusal(
        `${shown} is below the mid ${midText}, where it could not fill; give a \`price\` from the mid up to ${far}.`,
      )
    }
    if (compareDecimals(worst, multiply(mid, BUY_BAND)) > 0) {
      throw refusal(`${shown} is more than 5% above the mid ${midText}; give a \`price\` from the mid up to ${far}.`)
    }
    return
  }
  if (order > 0) {
    throw refusal(
      `${shown} is above the mid ${midText}, where it could not fill; give a \`price\` from ${far} up to the mid.`,
    )
  }
  if (compareDecimals(worst, multiply(mid, SELL_BAND)) < 0) {
    throw refusal(`${shown} is more than 5% below the mid ${midText}; give a \`price\` from ${far} up to the mid.`)
  }
}

/**
 * The refusals that read the market's prices, which the plan took from the listing when it was built. A market order
 * needs a mid (without one its worst price cannot be checked) and a worst price at the mid or up to 5% beyond it, on
 * the side where it can fill: a buy's from the mid up, a sell's from the mid down. Its legs must not trigger at once
 * against the mark price (the mid where there is none). A limit order reads no price here: its legs were checked
 * against its own price. `invalid_argument` when the plan fails; under the ledger's lock the same failure is `stale`.
 */
export function checkOrderPrices(plan: OrderPlan): void {
  if (plan.type !== "market") return
  const { mid, mark } = plan.prices
  if (mid === null) {
    throw refusal(
      `${plan.market.coin} has no mid price on ${plan.network.name} now, so a market order's worst price cannot be checked; place a limit order or try again later.`,
    )
  }
  checkBand(plan, mid)
  const reference = mark ?? mid
  for (const { kind, trigger } of plan.legs) {
    checkTriggerSide(plan.side, kind, decimalOf(trigger), reference, mark === null ? "mid price" : "mark price")
  }
}
