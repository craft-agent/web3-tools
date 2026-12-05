import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { word } from "../evm/abi"
import type { ClientOptions } from "../rpc/client"
import { readFeeWord } from "./fee-word"

/** The first four bytes of the Keccak-256 of `calculateCrossChainWithdrawalFee(bool,uint32)`, as 8 hex digits. */
export const WITHDRAWAL_FEE_SELECTOR = "e26f7d23"

/** USDC's decimals on Circle's side: a withdrawal's fee is in its smallest unit. */
export const CCTP_USDC_DECIMALS = 6

/** The calldata of `calculateCrossChainWithdrawalFee(shouldForward, destinationDomain)` with `shouldForward` true. */
function feeCall(destinationDomain: number): string {
  return `0x${WITHDRAWAL_FEE_SELECTOR}${word(1n)}${word(BigInt(destinationDomain))}`
}

/**
 * Circle's forwarding fee for a withdrawal from `network` to the CCTP domain `destinationDomain`, in USDC's smallest
 * unit (6 decimals), as HyperEVM's CoreDepositWallet gives it: `calculateCrossChainWithdrawalFee(true, domain)`, one
 * `uint256`. A failed read is thrown as the EVM client throws it, naming HyperEVM and never an endpoint; so is a revert
 * or an answer that is not one word, since a fee read as 0 would pass any ceiling.
 */
export async function readWithdrawalFee(
  network: HyperliquidNetworkKey,
  destinationDomain: number,
  options: ClientOptions = {},
): Promise<bigint> {
  return readFeeWord(network, feeCall(destinationDomain), "the withdrawal fee", options)
}
