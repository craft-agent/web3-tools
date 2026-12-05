/** A perp's price has at most this many decimals less its `szDecimals`. */
const PERP_PRICE_DECIMALS = 6

/** A spot pair's price has at most this many decimals less its base token's `szDecimals`. */
const SPOT_PRICE_DECIMALS = 8

/**
 * The most decimals a perp's price may have: `6 − szDecimals`, never below 0. A price also has at most 5 significant
 * figures, and a whole number is always allowed.
 */
export function perpPriceDecimals(szDecimals: number): number {
  return Math.max(0, PERP_PRICE_DECIMALS - szDecimals)
}

/**
 * The most decimals a spot pair's price may have: `8 − szDecimals` of its base token, never below 0. A price also has
 * at most 5 significant figures, and a whole number is always allowed.
 */
export function spotPriceDecimals(szDecimals: number): number {
  return Math.max(0, SPOT_PRICE_DECIMALS - szDecimals)
}
