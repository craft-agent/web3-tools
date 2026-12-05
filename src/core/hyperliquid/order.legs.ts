import type { OrderLeg } from "./action"
import { compareDecimals, formatExact, multiply, type Decimal } from "./decimal"
import { refusal } from "./order.refusal"
import { snapToPriceStep } from "./order.step"

/** Which leg of an order a trigger is: the take-profit or the stop-loss. */
export type LegKind = "tp" | "sl"

/** The side of an order. */
export type Side = "buy" | "sell"

/** One take-profit or stop-loss leg: its trigger and the worst price it fills at, as the wire writes them. */
export type OrderLegPlan = { kind: LegKind; trigger: string; price: string }

/** A leg's worst price lies a tenth beyond its trigger: 90% of it for a leg that sells, 110% for one that buys. */
const SELL_LEG_FACTOR: Decimal = { units: 9n, scale: 1 }
const BUY_LEG_FACTOR: Decimal = { units: 11n, scale: 1 }

/** The other side: a leg trades the other way from the order it protects. */
export function oppositeSide(side: Side): Side {
  return side === "buy" ? "sell" : "buy"
}

/**
 * The worst price a leg that trades on `legSide` fills at: a leg that sells fills down to a tenth below its trigger,
 * one that buys up to a tenth above. It is moved onto the price step towards the trigger (up for a sell, down for a
 * buy), so it never lies further than a tenth. Worked out from the trigger and the market's price decimals alone: no
 * market price enters it.
 */
export function legPriceOn(legSide: Side, trigger: Decimal, maxDecimals: number): Decimal {
  return legSide === "sell"
    ? snapToPriceStep(multiply(trigger, SELL_LEG_FACTOR), maxDecimals, "above")
    : snapToPriceStep(multiply(trigger, BUY_LEG_FACTOR), maxDecimals, "below")
}

/** The worst price a leg fills at, for the order of side `side` it protects: the leg trades the other way (see {@link legPriceOn}). */
export function legPriceOf(side: Side, trigger: Decimal, maxDecimals: number): Decimal {
  return legPriceOn(oppositeSide(side), trigger, maxDecimals)
}

/** The legs of `triggers`, each as the wire writes it, trading on `legSide`. */
export function legPlansOf(
  triggers: readonly { kind: LegKind; trigger: Decimal }[],
  legSide: Side,
  maxDecimals: number,
): OrderLegPlan[] {
  return triggers.map(({ kind, trigger }) => ({
    kind,
    trigger: formatExact(trigger),
    price: formatExact(legPriceOn(legSide, trigger, maxDecimals)),
  }))
}

/** The reduce-only trigger order of `leg` on `asset`, which fills at the market, buying when `isBuy`. */
export function triggerOrder(asset: number, isBuy: boolean, size: string, leg: OrderLegPlan): OrderLeg {
  return {
    asset,
    isBuy,
    price: leg.price,
    size,
    reduceOnly: true,
    type: { trigger: { price: leg.trigger, kind: leg.kind } },
  }
}

/**
 * Refuses a trigger that would fire at once: a buy's take-profit and a sell's stop-loss must lie above `reference`, a
 * buy's stop-loss and a sell's take-profit below it. `referenceName` says what the reference is, for the message, and
 * `subject` names the trigger in it (by default as the side's own: `A buy's \`tp\``).
 */
export function checkTriggerSide(
  side: Side,
  kind: LegKind,
  trigger: Decimal,
  reference: Decimal,
  referenceName: string,
  subject = `A ${side}'s \`${kind}\``,
): void {
  const above = (side === "buy") === (kind === "tp")
  const order = compareDecimals(trigger, reference)
  if (above ? order > 0 : order < 0) return
  throw refusal(
    `${subject} must be ${above ? "above" : "below"} the ${referenceName} (${formatExact(reference)}), or it would trigger at once; ${formatExact(trigger)} is not.`,
  )
}
