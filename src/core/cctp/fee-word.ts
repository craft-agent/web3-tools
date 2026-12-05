import { hyperEvm } from "../chains/hyperevm"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { bytesOfHex, readWord, WORD_BYTES } from "../evm/abi"
import { callView } from "../evm/reads"
import { evmClient, type ClientOptions } from "../rpc/client"

/**
 * The one `uint256` that the CoreDepositWallet of `network`'s HyperEVM answers to `calldata`. A failed read is thrown
 * as the EVM client throws it, naming HyperEVM and never an endpoint; so is a revert or an answer that is not one
 * word, which says it did not give `what` as one number.
 */
export async function readFeeWord(
  network: HyperliquidNetworkKey,
  calldata: string,
  what: string,
  options: ClientOptions,
): Promise<bigint> {
  const evm = hyperEvm(network)
  const client = evmClient(evm, options)
  const answer = await callView(client, evm.coreDepositWallet, calldata)
  const bytes = answer.reverted ? undefined : bytesOfHex(answer.data)
  if (bytes?.length !== WORD_BYTES) {
    throw new ToolError("upstream_error", `${client.name} did not give ${what} as one number.`)
  }
  return readWord(bytes, 0)
}
