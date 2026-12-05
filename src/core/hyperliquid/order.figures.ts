import type { OrderLeg } from "./action"
import { compareDecimals, formatExact, multiply, type Decimal } from "./decimal"
import type { LegKind } from "./order.legs"
import { refusal } from "./order.refusal"
import {
  PRICE_SIGNIFICANT_FIGURES,
  priceNeighbours,
  sizeNeighbours,
  trimDecimal,
  type StepNeighbours,
} from "./order.step"
import type { ListedPrices, ResolvedMarket } from "./resolve"
import { decimalOf } from "./venue.decimal"

/** The venue refuses an order worth less than this, in the quote token of the market. */
const MIN_NOTIONAL: Decimal = { units: 10n, scale: 0 }

/** The wire's word for each way an order rests or fills. */
export const TIME_IN_FORCE = { gtc: "Gtc", alo: "Alo", ioc: "Ioc" } as const

/** How an order rests or fills: a market order is an immediate-or-cancel limit order. */
export type OrderTif = keyof typeof TIME_IN_FORCE

/** The way of resting or filling that the wire's word `wire` stands for, `undefined` for any other word. */
export function tifOfWire(wire: string | null | undefined): OrderTif | undefined {
  return (Object.keys(TIME_IN_FORCE) as OrderTif[]).find((tif) => TIME_IN_FORCE[tif] === wire)
}

/** The reduce-only or plain limit order on `asset` at `price` for `size`, resting or filling as `tif` says, buying when `isBuy`. */
export function limitOrder(
  asset: number,
  isBuy: boolean,
  { price, size, tif }: { price: string; size: string; tif: OrderTif },
  reduceOnly: boolean,
): OrderLeg {
  return { asset, isBuy, price, size, reduceOnly, type: { limit: TIME_IN_FORCE[tif] } }
}

/** The mid and the mark price a plan took from its market's listing, as exact decimals; `null` where the listing had none. */
export type PlanPrices = { mid: Decimal | null; mark: Decimal | null }

/** The prices of a listing as the plan holds them. */
export function planPricesOf({ mid, mark }: ListedPrices): PlanPrices {
  return { mid: mid === null ? null : decimalOf(mid), mark: mark === null ? null : decimalOf(mark) }
}

/** `valid below and above`, or the one valid price or size above when nothing valid lies below. */
function neighboursText(unit: "price" | "size", { below, above }: StepNeighbours): string {
  const nearest =
    below === null
      ? `the nearest valid ${unit} is ${formatExact(above)} (none below)`
      : `the nearest valid ${unit}s are ${formatExact(below)} below and ${formatExact(above)} above`
  return `${nearest}; it is never rounded.`
}

/** `text` as an exact decimal above 0, without trailing zeros; `what` names it in a refusal. */
function positive(text: string, what: string): Decimal {
  const value = trimDecimal(decimalOf(text))
  if (value.units === 0n) throw refusal(`${what} must be more than 0.`)
  return value
}

/** The size `text` on the market's size step, as an exact decimal above 0; one off the step is refused with the valid sizes on either side. */
export function sizeOn(text: string, market: ResolvedMarket): Decimal {
  const size = positive(text, "`size`")
  const near = sizeNeighbours(size, market.sz_decimals)
  if (near === null) return size
  throw refusal(
    `The \`size\` ${text} has more than the ${market.sz_decimals} decimals ${market.coin} takes; ${neighboursText("size", near)}`,
  )
}

/** The price `text`, which `what` names, on the market's price step, as an exact decimal above 0; one off the step is refused with the valid prices on either side. */
export function priceOn(what: "price" | LegKind, text: string, market: ResolvedMarket): Decimal {
  const price = positive(text, `\`${what}\``)
  const near = priceNeighbours(price, market.price_decimals)
  if (near === null) return price
  throw refusal(
    `The \`${what}\` ${text} is not on the price step of ${market.coin} (a whole number, or at most ${PRICE_SIGNIFICANT_FIGURES} significant figures and ${market.price_decimals} decimals); ${neighboursText("price", near)}`,
  )
}

/** The triggers of the legs the call asks for, take-profit first, each on the price step; two of one price are refused. */
export function triggersOf(
  { tp, sl }: { tp?: string | undefined; sl?: string | undefined },
  market: ResolvedMarket,
): { kind: LegKind; trigger: Decimal }[] {
  const triggers: { kind: LegKind; trigger: Decimal }[] = []
  if (tp !== undefined) triggers.push({ kind: "tp", trigger: priceOn("tp", tp, market) })
  if (sl !== undefined) triggers.push({ kind: "sl", trigger: priceOn("sl", sl, market) })
  const [first, second] = triggers
  if (first && second && compareDecimals(first.trigger, second.trigger) === 0) {
    throw refusal("`tp` and `sl` are the same price; give two triggers.")
  }
  return triggers
}

/** What an order of `size` at `price` is worth, exact, refused when it is under the venue's minimum of 10 of `quote`. */
export function notionalOf(size: Decimal, price: Decimal, quote: string): Decimal {
  const notional = multiply(size, price)
  if (compareDecimals(notional, MIN_NOTIONAL) < 0) {
    throw refusal(
      `The order is worth ${formatExact(notional)} ${quote} (\`size\` times \`price\`), under the venue's minimum of 10 ${quote}.`,
    )
  }
  return notional
}
