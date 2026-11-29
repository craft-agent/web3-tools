/** A price is written with this many significant digits. */
const PRICE_SIGNIFICANT_DIGITS = 8

/** A total (a market cap, a value) is written with this many decimals. */
const TOTAL_DECIMALS = 2

/** `toFixed` writes a number from this size in exponent form. */
const MAX_FIXED = 1e21

const CENTS = 100n

const PERCENT_SCALE = 100

const MS_PER_SECOND = 1000

/** The digits after the point that are only zeros, with the point when none is left. */
const TRAILING_ZEROS = /\.?0+$/

/**
 * `value` rounded to 8 significant digits and written in plain notation, never in exponent form, without trailing
 * zeros: `1649.73`, `0.0000012345679`, `123456790`. The rounding is of the digits CoinGecko's number prints, so no
 * float noise reaches the text.
 */
export function priceText(value: number): string {
  if (value === 0) return "0"
  const [mantissa = "", exponent = "0"] = value.toExponential(PRICE_SIGNIFICANT_DIGITS - 1).split("e")
  const digits = mantissa.replace(".", "")
  const power = Number(exponent)
  const last = PRICE_SIGNIFICANT_DIGITS - 1
  let text: string
  if (power >= last) text = digits + "0".repeat(power - last)
  else if (power >= 0) text = `${digits.slice(0, power + 1)}.${digits.slice(power + 1)}`
  else text = `0.${"0".repeat(-power - 1)}${digits}`
  return text.includes(".") ? text.replace(TRAILING_ZEROS, "") : text
}

/** `value` as a total with 2 decimals: `201761088976.66`. */
export function totalText(value: number): string {
  return value >= MAX_FIXED ? `${BigInt(Math.round(value))}.00` : value.toFixed(TOTAL_DECIMALS)
}

/** A percentage to 2 decimals. */
export function percentOf(value: number): number {
  return Math.round(value * PERCENT_SCALE) / PERCENT_SCALE
}

/** `seconds` since the epoch as an ISO 8601 time in UTC, to the second; `null` for anything that is no time. */
export function isoSeconds(seconds: unknown): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return null
  const date = new Date(seconds * MS_PER_SECOND)
  return Number.isNaN(date.getTime()) ? null : date.toISOString().replace(/\.\d{3}Z$/, "Z")
}

/** USD cents of `raw` smallest units of a token with `decimals`, at `usd` a whole token (a decimal string): exact, rounded half up. */
export function usdCents(raw: bigint, decimals: number, usd: string): bigint {
  const [whole = "0", fraction = ""] = usd.split(".")
  const scale = 10n ** BigInt(decimals + fraction.length)
  return (2n * raw * BigInt(whole + fraction) * CENTS + scale) / (2n * scale)
}

/** Cents as a total with 2 decimals: `150050n` is `1500.50`. */
export function centsText(cents: bigint): string {
  const fraction = (cents % CENTS).toString().padStart(2, "0")
  return `${cents / CENTS}.${fraction}`
}
