import type { FakeRpcAnswer } from "../rpc/testing"
import { quantityHex } from "./abi"
import { blockHashOf, type FakeLog, type FakeReceipt } from "./testing.shapes"
import { nodeError } from "./testing.answers"

/** How the fake refuses a range it will not answer: too many results (-32005), too large a block range, or HTTP 413. */
export type FakeLogRefusal = "results" | "range" | "http413"

/** A log a test added to a block directly, whatever transaction it came from. */
export type DirectLog = { block: bigint; log: FakeLog; hash: string }

/** What `eth_getLogs` is bounded by on the fake. */
export type FakeLogLimits = {
  head: bigint
  /** The most blocks one request may span; a wider one is refused as `refusal` says. */
  maxRange: bigint | undefined
  refusal: FakeLogRefusal
}

type Stored = { block: bigint; log: FakeLog; hash: string; txIndex: number; logIndex: number }

const DIRECT_TX_INDEX = Number.MAX_SAFE_INTEGER

const QUANTITY = /^0x[0-9a-fA-F]+$/
const TOO_LARGE_CODE = -32005
const INVALID_PARAMS_CODE = -32602

const REFUSALS: Record<FakeLogRefusal, FakeRpcAnswer> = {
  results: { error: { code: TOO_LARGE_CODE, message: "query returned more than 10000 results" } },
  range: { error: { code: INVALID_PARAMS_CODE, message: "block range is too large" } },
  http413: { http: { status: 413, body: "Payload Too Large" } },
}

/** Every log of the receipts and of the direct additions, each block's in order, with the index a node would give it. */
function stored(receipts: readonly FakeReceipt[], direct: readonly DirectLog[]): Stored[] {
  const next = new Map<bigint, number>()
  const all: Omit<Stored, "logIndex">[] = [
    ...receipts.flatMap((receipt) =>
      (receipt.logs ?? []).map((log) => ({
        block: receipt.blockNumber,
        log,
        hash: receipt.tx.hash,
        txIndex: receipt.index,
      })),
    ),
    ...direct.map((entry) => ({ ...entry, txIndex: DIRECT_TX_INDEX })),
  ]
  return all.map((entry) => {
    const logIndex = next.get(entry.block) ?? 0
    next.set(entry.block, logIndex + 1)
    return { ...entry, logIndex }
  })
}

function matchesTopic(wanted: unknown, topic: string | undefined): boolean {
  if (wanted === null || wanted === undefined) return true
  if (topic === undefined) return false
  const options = Array.isArray(wanted) ? wanted : [wanted]
  return options.some((option) => String(option).toLowerCase() === topic.toLowerCase())
}

function matches(entry: Stored, filter: { address?: unknown; topics?: unknown }): boolean {
  if (filter.address !== undefined) {
    const addresses = (Array.isArray(filter.address) ? filter.address : [filter.address]).map((address) =>
      String(address).toLowerCase(),
    )
    if (!addresses.includes(entry.log.address.toLowerCase())) return false
  }
  const topics = Array.isArray(filter.topics) ? filter.topics : []
  return topics.every((wanted, index) => matchesTopic(wanted, entry.log.topics[index]))
}

function nodeLog(entry: Stored): Record<string, unknown> {
  return {
    address: entry.log.address,
    topics: entry.log.topics,
    data: entry.log.data,
    blockNumber: quantityHex(entry.block),
    blockHash: blockHashOf(entry.block),
    transactionHash: entry.hash,
    transactionIndex: quantityHex(BigInt(entry.txIndex === DIRECT_TX_INDEX ? 0 : entry.txIndex)),
    logIndex: quantityHex(BigInt(entry.logIndex)),
    removed: false,
  }
}

/**
 * The answer of `eth_getLogs` over the logs of `receipts` and `direct`, as a node gives it: ascending, filtered by
 * address and by topic (a `null` matches anything, an array matches any of its topics). The range must be numbers
 * (a tag is refused, so a test sees a scan that does not pin its blocks), not beyond the head, and within the limit.
 */
export function answerLogs(
  params: readonly unknown[],
  receipts: readonly FakeReceipt[],
  direct: readonly DirectLog[],
  limits: FakeLogLimits,
): FakeRpcAnswer {
  const filter = (params[0] ?? {}) as { fromBlock?: unknown; toBlock?: unknown; address?: unknown; topics?: unknown }
  const { fromBlock, toBlock } = filter
  if (
    typeof fromBlock !== "string" ||
    typeof toBlock !== "string" ||
    !QUANTITY.test(fromBlock) ||
    !QUANTITY.test(toBlock)
  ) {
    return nodeError("the range of eth_getLogs must be block numbers")
  }
  const from = BigInt(fromBlock)
  const to = BigInt(toBlock)
  if (to > limits.head || from > to) return nodeError("invalid block range")
  if (limits.maxRange !== undefined && to - from + 1n > limits.maxRange) return REFUSALS[limits.refusal]
  const found = stored(receipts, direct).filter(
    (entry) => entry.block >= from && entry.block <= to && matches(entry, filter),
  )
  return { result: found.map(nodeLog) }
}
