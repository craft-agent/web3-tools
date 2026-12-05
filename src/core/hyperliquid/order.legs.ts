import { compareDecimals, formatExact, multiply, type Decimal } from "./decimal"
import { refusal } from "./order.refusal"
import { snapToPriceStep } from "./order.step"

/** Which leg of an order a trigger is: the take-profit or the stop-loss. */
export type LegKind = "tp" | "sl"

/** A leg's worst price lies a tenth beyond its trigger: 90% of it for a leg that sells, 110% for one that buys. */
const SELL_LEG_FACTOR: Decimal = { units: 9n, scale: 1 }
const BUY_LEG_FACTOR: Decimal = { units: 11n, scale: 1 }

/**
 * The worst price a leg fills at, for the order of side `side` it protects: the leg trades the other way, so after a
 * buy it sells down to a tenth below its trigger, after a sell it buys up to a tenth above. It is moved onto the price
 * step towards the trigger (up for a sell, down for a buy), so it never lies further than a tenth. Worked out from the
 * trigger and the market's price decimals alone: no market price enters it.
 */
export function legPriceOf(side: "buy" | "sell", trigger: Decimal, maxDecimals: number): Decimal {
  return side === "buy"
    ? snapToPriceStep(multiply(trigger, SELL_LEG_FACTOR), maxDecimals, "above")
    : snapToPriceStep(multiply(trigger, BUY_LEG_FACTOR), maxDecimals, "below")
}

/**
 * Refuses a trigger that would fire at once: a buy's take-profit and a sell's stop-loss must lie above `reference`, a
 * buy's stop-loss and a sell's take-profit below it. `referenceName` says what the reference is, for the message.
 */
export function checkTriggerSide(
  side: "buy" | "sell",
  kind: LegKind,
  trigger: Decimal,
  reference: Decimal,
  referenceName: string,
): void {
  const above = (side === "buy") === (kind === "tp")
  const order = compareDecimals(trigger, reference)
  if (above ? order > 0 : order < 0) return
  throw refusal(
    `A ${side}'s \`${kind}\` must be ${above ? "above" : "below"} the ${referenceName} (${formatExact(reference)}), or it would trigger at once; ${formatExact(trigger)} is not.`,
  )
}
