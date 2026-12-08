import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { addressWord } from "./abi"
import type { PinnedBlock } from "./block"
import { parseEvmAddress } from "./address"
import { scanLogs, type ScanCoverage } from "./logs.scan"
import { isNativeLogEmitter } from "./native.log"
import { hasIndex, indexedTokens, MAX_INDEXED_TOKENS } from "./read.alchemy"
import { ERC20_TOPICS, EVENT_TOPICS } from "./read.topics"

/** Where the token contracts of a portfolio were found. */
export type PortfolioSource = "alchemy_index" | "transfer_logs"

/** The token contracts an address may hold, where they came from, and what that search did not cover. */
export type Candidates = {
  source: PortfolioSource
  /**
   * Distinct, in checksum case, at most 500, and never the native coin's own ERC-20 form nor the system address a chain
   * logs native transfers from.
   */
  contracts: string[]
  /** More contracts were found than the 500 kept. */
  more: boolean
  coverage: ScanCoverage | null
  notRead: string[]
}

function withoutNative(chain: EvmChain, contracts: Iterable<string>): string[] {
  const native = chain.nativeToken?.toLowerCase()
  return [...new Set(contracts)].filter((address) => address.toLowerCase() !== native && !isNativeLogEmitter(address))
}

/**
 * The ERC-20 contracts `owner` may hold: Alchemy's index where the client reaches the chain through it, else the
 * contracts of the ERC-20 `Transfer` logs to `owner` in the last `blocks` blocks up to `block` (a scan of at most 24
 * requests, whose coverage the result carries). Either way these are candidates: what is held is read at `block`.
 * A failure of the index or of a request is named in `notRead`, since fewer contracts must never pass for all of them.
 */
export async function findCandidates(
  client: JsonRpcClient,
  chain: EvmChain,
  owner: string,
  block: PinnedBlock,
  blocks: number,
): Promise<Candidates> {
  if (hasIndex(client)) {
    const { contracts, more, failure } = await indexedTokens(client, owner)
    return {
      source: "alchemy_index",
      contracts: withoutNative(chain, contracts),
      more,
      coverage: null,
      notRead: failure === null ? [] : [`Alchemy's token index: ${failure}`],
    }
  }
  const from = block.number - BigInt(blocks) + 1n
  const range = { from: from > 0n ? from : 0n, to: block.number }
  const topics = [EVENT_TOPICS.transfer, null, `0x${addressWord(owner)}`]
  const { logs, coverage, failure } = await scanLogs(client, { topics }, range)
  const found = withoutNative(
    chain,
    logs.filter((log) => log.topics.length === ERC20_TOPICS).map((log) => parseEvmAddress(log.address)),
  )
  return {
    source: "transfer_logs",
    contracts: found.slice(0, MAX_INDEXED_TOKENS),
    more: found.length > MAX_INDEXED_TOKENS,
    coverage,
    notRead: failure === null ? [] : [`transfer logs: ${failure}`],
  }
}
