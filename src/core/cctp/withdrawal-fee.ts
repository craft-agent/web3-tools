import { hyperEvm } from "../chains/hyperevm"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { bytesOfHex, readWord, word, WORD_BYTES } from "../evm/abi"
import { callView } from "../evm/reads"
import { evmClient, type ClientOptions } from "../rpc/client"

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
  const evm = hyperEvm(network)
  const client = evmClient(evm, options)
  const answer = await callView(client, evm.coreDepositWallet, feeCall(destinationDomain))
  const bytes = answer.reverted ? undefined : bytesOfHex(answer.data)
  if (bytes?.length !== WORD_BYTES) {
    throw new ToolError("upstream_error", `${client.name} did not give the withdrawal fee as one number.`)
  }
  return readWord(bytes, 0)
}
