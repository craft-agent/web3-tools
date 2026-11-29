import type { z } from "zod"
import { ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { bytesOfHex, quantityHex } from "./abi"
import { decodeRevertData } from "./abi.decode"
import type { SourceDeps } from "./abi.sources.types"
import { atBlock } from "./block"
import type { ResolvedAbi } from "./proxy"
import type { NodeTransaction } from "./read.transaction.node"
import type { transactionSchema } from "./read.transaction.schema"
import { isRevert } from "./reads"

type Revert = NonNullable<z.output<typeof transactionSchema>["revert"]>

function replayNote(block: bigint, outcome?: string): string {
  const what = `Replayed as eth_call with the transaction's sender, recipient, data, value and gas limit against the state at the end of block ${block - 1n}, not at the transaction's position in block ${block}: transactions before it in its block are not applied, so the result can differ from what the chain saw.`
  return outcome === undefined ? what : `${what} ${outcome}`
}

/**
 * Why a failed transaction reverted, by replaying it as `eth_call` at the block before its own and decoding the
 * revert data with `abi` (the ABI of its `to`, when it was read), as `decodeRevertData` does. The replay is not the
 * chain's own record: it runs against the state before the block, and says so. A replay that does not revert, one that
 * gives no revert data, and one that cannot run at all are `reason: null` with a `note` saying which.
 */
export async function replayRevert(
  client: JsonRpcClient,
  tx: NodeTransaction,
  block: bigint,
  abi: ResolvedAbi | undefined,
  deps: SourceDeps,
): Promise<Revert> {
  const stateBlock = quantityHex(block - 1n)
  const call = {
    from: tx.from,
    ...(tx.to === null ? {} : { to: tx.to }),
    data: tx.data,
    value: quantityHex(tx.value),
    gas: quantityHex(tx.gasLimit),
  }
  const base = { replayed: true as const, state_block: String(block - 1n) }
  try {
    await atBlock(client, stateBlock, () => client.call("eth_call", [call, stateBlock]))
  } catch (error) {
    if (isRevert(error)) {
      const data = error.rpc.data
      if (typeof data !== "string" || bytesOfHex(data) === undefined) {
        return { ...base, reason: null, note: replayNote(block, "The node gave no revert data with it.") }
      }
      const { decoding } = await decodeRevertData(data, { abi: abi?.abi, deps })
      return { ...base, reason: decoding, note: replayNote(block) }
    }
    if (error instanceof ToolError) {
      return { ...base, reason: null, note: replayNote(block, `The replay could not run: ${error.message}`) }
    }
    throw error
  }
  return { ...base, reason: null, note: replayNote(block, "It did not revert there.") }
}
