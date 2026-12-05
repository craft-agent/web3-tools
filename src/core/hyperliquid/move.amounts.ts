import type { Decimal } from "./decimal"

/** What opening an account at the destination costs, in USDC. */
export const OPENING_FEE: Decimal = { units: 1n, scale: 0 }

/** No amount of anything. */
export const NOTHING: Decimal = { units: 0n, scale: 0 }
