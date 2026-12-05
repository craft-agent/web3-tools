import { ToolError } from "../errors"
import type { Decimal } from "./decimal"

/** A price has at most this many significant figures, unless it is a whole number. */
export const PRICE_SIGNIFICANT_FIGURES = 5

/** The valid values on either side of one that is off its step; `below` is `null` where the only value below is 0. */
export type StepNeighbours = { below: Decimal | null; above: Decimal }

function pow10(exponent: number): bigint {
  return 10n ** BigInt(exponent)
}

/** `value` without the trailing zeros of its fraction (`1.50` is `1.5`); a whole number keeps its zeros (`100`). */
export function trimDecimal(value: Decimal): Decimal {
  let { units, scale } = value
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n
    scale -= 1
  }
  return { units, scale }
}

/**
 * The most decimals a price of `value`'s magnitude may have: what is left of its 5 significant figures, and never more
 * than the market's `maxDecimals`. A whole number is always valid, so this is 0 at the least.
 */
function decimalsAllowed(value: Decimal, maxDecimals: number): number {
  const exponent = value.units.toString().length - 1 - value.scale
  return Math.max(0, Math.min(maxDecimals, PRICE_SIGNIFICANT_FIGURES - 1 - exponent))
}

/** The multiples of 10^-`decimals` on either side of `value`, or `null` when it is one; `value` has no trailing zeros. */
function neighboursAt(value: Decimal, decimals: number): StepNeighbours | null {
  if (value.scale <= decimals) return null
  const below = value.units / pow10(value.scale - decimals)
  return {
    below: below === 0n ? null : { units: below, scale: decimals },
    above: { units: below + 1n, scale: decimals },
  }
}

/**
 * The valid prices on either side of `price` when it is off the market's price step, `null` when it is on it: a whole
 * number, or at most 5 significant figures and `maxDecimals` decimals. Exact, and never rounded: `price` is not
 * negative.
 */
export function priceNeighbours(price: Decimal, maxDecimals: number): StepNeighbours | null {
  const trimmed = trimDecimal(price)
  return neighboursAt(trimmed, decimalsAllowed(trimmed, maxDecimals))
}

/** The valid sizes on either side of `size` when it has more than `szDecimals` decimals, `null` when it does not. */
export function sizeNeighbours(size: Decimal, szDecimals: number): StepNeighbours | null {
  return neighboursAt(trimDecimal(size), szDecimals)
}

/**
 * `price` on the market's price step, moved towards `direction` when it is off it: `above` is its next valid price up,
 * `below` the one down. A price on the step comes back as it is, without trailing zeros.
 */
export function snapToPriceStep(price: Decimal, maxDecimals: number, direction: "above" | "below"): Decimal {
  const neighbours = priceNeighbours(price, maxDecimals)
  if (neighbours === null) return trimDecimal(price)
  const snapped = neighbours[direction]
  if (snapped === null) {
    throw new ToolError("internal_error", "A price above 0 has no valid price below it on the market's step.")
  }
  return snapped
}
