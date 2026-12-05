import { formatAmount } from "../amount"
import { CCTP_USDC_DECIMALS } from "../cctp/withdrawal-fee"
import { USDC_NAME } from "./listing.tokens"

/** USDC's smallest units in a whole USDC. */
export const UNITS_PER_USDC = 10n ** BigInt(CCTP_USDC_DECIMALS)

/** `units` of USDC's smallest unit as a decimal string of USDC, exact and without trailing zeros. */
export function formatUsdc(units: bigint): string {
  return formatAmount(units, CCTP_USDC_DECIMALS)
}

/** `units` of USDC's smallest unit as a message names it. */
export function usd(units: bigint): string {
  return `${formatUsdc(units)} ${USDC_NAME}`
}
