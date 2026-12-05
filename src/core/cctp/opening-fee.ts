import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import type { ClientOptions } from "../rpc/client"
import { readFeeWord } from "./fee-word"
import { CCTP_USDC_DECIMALS } from "./withdrawal-fee"

/** The first four bytes of the Keccak-256 of `newCoreAccountFee()`, as 8 hex digits. */
export const OPENING_FEE_SELECTOR = "820b3e1e"

/** The decimals the CoreDepositWallet gives the opening fee in. */
const CORE_FEE_DECIMALS = 8

/** What one unit of USDC's smallest unit is worth in the fee's own unit. */
const CORE_UNITS_PER_USDC_UNIT = 10n ** BigInt(CORE_FEE_DECIMALS - CCTP_USDC_DECIMALS)

/**
 * What it costs to open a Hyperliquid account that a deposit credits and that does not exist yet, in USDC's smallest
 * unit (6 decimals), rounded up, as the CoreDepositWallet of `network`'s HyperEVM gives it: `newCoreAccountFee()`, one
 * `uint256` in 8 decimals. A failed read is thrown as the EVM client throws it, naming HyperEVM and never an endpoint;
 * so is a revert or an answer that is not one word, since a fee read as 0 would hide what is taken.
 */
export async function readOpeningFee(network: HyperliquidNetworkKey, options: ClientOptions = {}): Promise<bigint> {
  const fee = await readFeeWord(network, `0x${OPENING_FEE_SELECTOR}`, "the account opening fee", options)
  return (fee + CORE_UNITS_PER_USDC_UNIT - 1n) / CORE_UNITS_PER_USDC_UNIT
}
