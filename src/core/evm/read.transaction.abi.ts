import type { EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import type { SourceDeps } from "./abi.sources.types"
import type { PinnedBlock } from "./block"
import { resolveContractAbi, type ResolvedAbi } from "./proxy"

/** Reads the ABI of the contract at an address; `undefined` when the node keeps no state for the block it is read at. */
export type AbiReader = (address: string) => Promise<ResolvedAbi | undefined>

/** Whether `error` is a node saying it keeps no state for the block a read was made at. */
export function isNoHistory(error: unknown): boolean {
  return error instanceof ToolError && error.details?.reason === "no_history"
}

/**
 * A reader of contract ABIs at `block`, each address read once whoever asks (the call's `to` and the emitter of a log
 * can be one contract). A node that keeps no state for the block gives `undefined`, which the caller reports as not
 * read; any other failure propagates.
 */
export function abiReaderAt(chain: EvmChain, client: JsonRpcClient, block: PinnedBlock, deps: SourceDeps): AbiReader {
  const held = new Map<string, Promise<ResolvedAbi | undefined>>()
  return (address) => {
    const key = address.toLowerCase()
    let read = held.get(key)
    if (!read) {
      read = resolveContractAbi(chain, client, address, block, deps).catch((error: unknown) => {
        if (isNoHistory(error)) return undefined
        throw error
      })
      held.set(key, read)
    }
    return read
  }
}
