import type { FakeRpcAnswer, FakeRpcRequest } from "../rpc/testing"
import { nodeError, toBigInt } from "./testing.answers"
import { addressKey } from "./testing.contracts"

/** What decides the block a tag or number means on a fake chain. */
export type FakeBlocks = {
  /** The latest block. */
  head: bigint
  /** How many blocks `safe` trails the head. */
  safeLag: number
  /** How many blocks `finalized` trails the head. */
  finalizedLag: number
}

/** Where the block argument sits in the params of each state method. */
const STATE_BLOCK_POSITIONS: Readonly<Record<string, number>> = {
  eth_getBalance: 1,
  eth_getCode: 1,
  eth_call: 1,
  eth_getTransactionCount: 1,
  eth_getStorageAt: 2,
}

const HEX_QUANTITY = /^0x[0-9a-fA-F]+$/

/** The key a map of the fake holds the word at `slot` of `address` under. */
export function storageKey(address: string, slot: bigint): string {
  return `${addressKey(address)}:${slot.toString(16)}`
}

function behind(head: bigint, lag: number): bigint {
  return head > BigInt(lag) ? head - BigInt(lag) : 0n
}

/**
 * The block number a block argument means: `latest` and `pending` (and none) the head, `safe` and `finalized` the
 * head less their lags, `earliest` 0, a hex quantity itself. Anything else reads as the head.
 */
export function blockNumberOf(tag: unknown, blocks: FakeBlocks): bigint {
  if (tag === "safe") return behind(blocks.head, blocks.safeLag)
  if (tag === "finalized") return behind(blocks.head, blocks.finalizedLag)
  if (tag === "earliest") return 0n
  return typeof tag === "string" && HEX_QUANTITY.test(tag) ? toBigInt(tag) : blocks.head
}

/**
 * The error a node gives for a state read of `tag`: `header not found` above the head, `missing trie node` below
 * `historyFrom`; `undefined` when it answers.
 */
export function stateRefusal(
  tag: unknown,
  blocks: FakeBlocks,
  historyFrom: number | undefined,
): FakeRpcAnswer | undefined {
  const number = blockNumberOf(tag, blocks)
  if (number > blocks.head) return nodeError("header not found")
  if (historyFrom !== undefined && number < BigInt(historyFrom)) {
    return nodeError(`missing trie node ${"0".repeat(64)} (path )`)
  }
  return undefined
}

/** The block argument of every state request in `requests`, in order, as it was sent. */
export function stateBlocksOf(requests: readonly FakeRpcRequest[]): unknown[] {
  return requests.flatMap((request) => {
    if (!Object.hasOwn(STATE_BLOCK_POSITIONS, request.method)) return []
    return [(request.params as unknown[])[STATE_BLOCK_POSITIONS[request.method] as number]]
  })
}
