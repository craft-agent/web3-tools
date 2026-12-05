import { formatAmount } from "../amount"

/** An exact decimal number: `units` ÷ 10^`scale`. The venue's figures are read into it and never into a float. */
export type Decimal = { readonly units: bigint; readonly scale: number }

/** An optional sign, digits and an optional fraction; no exponent, no spaces, no missing digit either side of the point. */
const DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/

/** No figure of the venue is longer; a longer text is no figure, and would only make a `bigint` of a stranger's size. */
const MAX_DECIMAL_LENGTH = 80

/** A rate in percent. */
export const PERCENT = 100n

function pow10(exponent: number): bigint {
  return 10n ** BigInt(exponent)
}

/** Both values' units at the larger of their scales, with that scale. */
function align(a: Decimal, b: Decimal): { a: bigint; b: bigint; scale: number } {
  const scale = Math.max(a.scale, b.scale)
  return { a: a.units * pow10(scale - a.scale), b: b.units * pow10(scale - b.scale), scale }
}

/** `numerator ÷ denominator` as a whole number, rounded half away from zero; `denominator` is not 0. */
function divideRounded(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n !== denominator < 0n
  const top = numerator < 0n ? -numerator : numerator
  const bottom = denominator < 0n ? -denominator : denominator
  const quotient = (2n * top + bottom) / (2n * bottom)
  return negative ? -quotient : quotient
}

/** `text` as an exact decimal, or `null` when it is not one: a sign, digits and a fraction are the only parts allowed. */
export function parseDecimal(text: string): Decimal | null {
  const match = text.length <= MAX_DECIMAL_LENGTH ? DECIMAL_PATTERN.exec(text) : null
  if (!match) return null
  const [, sign, whole, fraction = ""] = match
  const units = BigInt(`${whole}${fraction}`)
  return { units: sign === "-" ? -units : units, scale: fraction.length }
}

/** The product of two decimals, exact. */
export function multiply(a: Decimal, b: Decimal): Decimal {
  return { units: a.units * b.units, scale: a.scale + b.scale }
}

/** A rate times a whole number, exact. */
export function times(rate: Decimal, whole: bigint): Decimal {
  return { units: rate.units * whole, scale: rate.scale }
}

/**
 * `(now − prev) ÷ prev × 100`, rounded half away from zero to `fractionDigits` fraction digits; `null` when `prev` is 0,
 * where no change can be told.
 */
export function percentChange(now: Decimal, prev: Decimal, fractionDigits: number): Decimal | null {
  if (prev.units === 0n) return null
  const aligned = align(now, prev)
  const units = divideRounded((aligned.a - aligned.b) * PERCENT * pow10(fractionDigits), aligned.b)
  return { units, scale: fractionDigits }
}

/** The sum of two decimals, exact. */
export function add(a: Decimal, b: Decimal): Decimal {
  const aligned = align(a, b)
  return { units: aligned.a + aligned.b, scale: aligned.scale }
}

/** The sum of `values`, exact; 0 for none. */
export function sum(values: readonly Decimal[]): Decimal {
  return values.reduce(add, { units: 0n, scale: 0 })
}

/** `a − b`, exact. */
export function subtract(a: Decimal, b: Decimal): Decimal {
  const aligned = align(a, b)
  return { units: aligned.a - aligned.b, scale: aligned.scale }
}

/** Half of `value`, exact: one more fraction digit than `value` has. */
export function halve(value: Decimal): Decimal {
  return { units: value.units * 5n, scale: value.scale + 1 }
}

/**
 * `numerator ÷ denominator × factor`, rounded half away from zero to `fractionDigits` fraction digits; `null` when
 * `denominator` is 0.
 */
export function ratio(
  numerator: Decimal,
  denominator: Decimal,
  factor: bigint,
  fractionDigits: number,
): Decimal | null {
  if (denominator.units === 0n) return null
  const top = numerator.units * pow10(denominator.scale) * factor * pow10(fractionDigits)
  return { units: divideRounded(top, denominator.units * pow10(numerator.scale)), scale: fractionDigits }
}

/** `value ÷ divisor`, rounded half away from zero to `fractionDigits` fraction digits; `divisor` is a whole number above 0. */
export function divideByWhole(value: Decimal, divisor: bigint, fractionDigits: number): Decimal {
  return {
    units: divideRounded(value.units * pow10(fractionDigits), divisor * pow10(value.scale)),
    scale: fractionDigits,
  }
}

/** The absolute value. */
export function absolute(value: Decimal): Decimal {
  return value.units < 0n ? { units: -value.units, scale: value.scale } : value
}

/** The smallest whole number that is not below `value`, exact; `value` is not negative. */
export function ceilWhole(value: Decimal): bigint {
  const step = pow10(value.scale)
  return (value.units + step - 1n) / step
}

/** A negative number when `a` is less than `b`, a positive one when it is more, 0 when they are equal; exact. */
export function compareDecimals(a: Decimal, b: Decimal): number {
  const aligned = align(a, b)
  if (aligned.a === aligned.b) return 0
  return aligned.a < aligned.b ? -1 : 1
}

/** `value` as a plain decimal string with every digit it has, without trailing zeros: the exact value, never rounded. */
export function formatExact(value: Decimal): string {
  return formatDecimal(value, value.scale)
}

/**
 * `value` as a plain decimal string with at most `fractionDigits` fraction digits: rounded half away from zero,
 * trailing zeros trimmed, no exponent and no sign on zero (`-0.001` to 2 digits is `0`).
 */
export function formatDecimal(value: Decimal, fractionDigits: number): string {
  const units =
    value.scale <= fractionDigits
      ? value.units * pow10(fractionDigits - value.scale)
      : divideRounded(value.units, pow10(value.scale - fractionDigits))
  return formatAmount(units, fractionDigits)
}
