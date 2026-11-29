import { MULTICALL3_ADDRESS, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { addressWord, bytesOfHex, bytesTail, readWord, word, WORD_BYTES, wordAt } from "./abi"
import { atBlock } from "./block"
import { callView, isRevert, nativeBalance } from "./reads"

/** What one call of a batch answered: its data as lower case `0x` hex, or that it reverted. */
export type CallResult = { ok: true; data: string } | { ok: false }

/** One call of a batch. */
export type BatchCall = { to: string; data: string }

/** How a batch is split and run; each is a whole number of at least 1. */
export type ReadManyOptions = {
  /** The most calls one Multicall3 request carries; defaults to 100. */
  chunk?: number
  /** The most requests in flight at once; defaults to 4. */
  concurrency?: number
}

/** The first four bytes of the Keccak-256 of `aggregate3((address,bool,bytes)[])`, as 8 hex digits. */
export const AGGREGATE3_SELECTOR = "82ad56cb"

/** The first four bytes of the Keccak-256 of `getEthBalance(address)`, as 8 hex digits. */
export const GET_ETH_BALANCE_SELECTOR = "4d2301cc"

const DEFAULT_CHUNK = 100
const DEFAULT_CONCURRENCY = 4

/** A call tuple's head: the target, `allowFailure` and the offset of the call's data, which follows the three words. */
const CALL_HEAD_BYTES = 3 * WORD_BYTES

/** A result tuple's head: `success` and the offset of the return data, which follows the two words. */
const RESULT_HEAD_BYTES = 2 * WORD_BYTES

const ALLOW_FAILURE = 1n

const EMPTY_DATA = "0x"

function malformed(client: JsonRpcClient): ToolError {
  return new ToolError(
    "upstream_error",
    `${client.name} answered Multicall3 with something that is not the reply of aggregate3.`,
  )
}

function checkSize(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ToolError("internal_error", `The ${name} of a batch of reads must be a whole number of at least 1.`)
  }
  return value
}

/** The calldata of `aggregate3` over `calls`, each allowed to fail. */
function aggregate3Call(calls: readonly BatchCall[]): string {
  const tuples = calls.map(
    (call) => `${addressWord(call.to)}${word(ALLOW_FAILURE)}${word(BigInt(CALL_HEAD_BYTES))}${bytesTail(call.data)}`,
  )
  let offset = calls.length * WORD_BYTES
  const offsets = tuples.map((tuple) => {
    const head = word(BigInt(offset))
    offset += tuple.length / 2
    return head
  })
  return `0x${AGGREGATE3_SELECTOR}${word(BigInt(WORD_BYTES))}${word(BigInt(calls.length))}${offsets.join("")}${tuples.join("")}`
}

/** `wordAt` as an offset into `bytes` of the same reply; `undefined` when it is not a whole-word offset inside it. */
function offsetAt(bytes: Uint8Array, at: number): number | undefined {
  const value = wordAt(bytes, at)
  if (value === undefined || value >= BigInt(bytes.length) || value % BigInt(WORD_BYTES) !== 0n) return undefined
  return Number(value)
}

/** The `(bool success, bytes returnData)[]` of `aggregate3`'s reply, `count` of them; `undefined` when it is anything else. */
function decodeAggregate3(reply: unknown, count: number): CallResult[] | undefined {
  const bytes = bytesOfHex(reply)
  if (!bytes) return undefined
  const hex = (reply as string).toLowerCase()
  const array = offsetAt(bytes, 0)
  if (array === undefined || wordAt(bytes, array) !== BigInt(count)) return undefined
  const elements = array + WORD_BYTES
  const results: CallResult[] = []
  for (let index = 0; index < count; index++) {
    const relative = offsetAt(bytes, elements + index * WORD_BYTES)
    if (relative === undefined) return undefined
    const tuple = elements + relative
    const success = wordAt(bytes, tuple)
    const dataOffset = offsetAt(bytes, tuple + WORD_BYTES)
    if ((success !== 0n && success !== 1n) || dataOffset === undefined || dataOffset < RESULT_HEAD_BYTES) {
      return undefined
    }
    const lengthAt = tuple + dataOffset
    const length = wordAt(bytes, lengthAt)
    const start = lengthAt + WORD_BYTES
    if (length === undefined || length > BigInt(bytes.length - start)) return undefined
    const end = start + Number(length)
    results.push(success === 1n ? { ok: true, data: `0x${hex.slice(2 + start * 2, 2 + end * 2)}` } : { ok: false })
  }
  return results
}

/**
 * Runs `task` over `items` with at most `limit` in flight, results in input order. After a failure no task starts, and the
 * first failure is thrown once the running ones have settled.
 */
async function inPool<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  let failure: { error: unknown } | undefined
  const worker = async (): Promise<void> => {
    while (!failure && next < items.length) {
      const index = next++
      try {
        results[index] = await task(items[index] as T)
      } catch (error) {
        failure ??= { error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  if (failure) throw failure.error
  return results
}

/**
 * One `aggregate3` request for `calls` at `block`; `undefined` when the batch cannot be answered that way: the
 * aggregate reverts, or `multicall` holds no code at that block (an empty answer).
 */
async function aggregate(
  client: JsonRpcClient,
  multicall: string,
  calls: readonly BatchCall[],
  block: string,
): Promise<CallResult[] | undefined> {
  const params = [{ to: multicall, data: aggregate3Call(calls) }, block]
  let reply: unknown
  try {
    reply = await atBlock(client, block, () => client.call<unknown>("eth_call", params))
  } catch (error) {
    if (isRevert(error)) return undefined
    throw error
  }
  if (reply === EMPTY_DATA) return undefined
  const results = decodeAggregate3(reply, calls.length)
  if (!results) throw malformed(client)
  return results
}

function chunksOf(count: number, size: number): number[][] {
  const chunks: number[][] = []
  for (let from = 0; from < count; from += size) {
    chunks.push(Array.from({ length: Math.min(size, count - from) }, (_, offset) => from + offset))
  }
  return chunks
}

/**
 * The results of `calls` at `block`: through Multicall3 in chunks where the chain has it, else, and for a chunk
 * Multicall3 cannot answer, through `single` for each call, never at another block.
 */
async function readBatched(
  client: JsonRpcClient,
  chain: EvmChain,
  calls: readonly BatchCall[],
  block: string,
  single: (index: number) => Promise<CallResult>,
  options: ReadManyOptions,
): Promise<CallResult[]> {
  const size = checkSize("chunk", options.chunk ?? DEFAULT_CHUNK)
  const concurrency = checkSize("concurrency", options.concurrency ?? DEFAULT_CONCURRENCY)
  const results = new Array<CallResult>(calls.length)
  let unanswered = calls.map((_, index) => index)
  if (chain.multicall !== undefined) {
    const multicall = chain.multicall
    const chunks = chunksOf(calls.length, size)
    const answers = await inPool(chunks, concurrency, (chunk) =>
      aggregate(
        client,
        multicall,
        chunk.map((index) => calls[index] as BatchCall),
        block,
      ),
    )
    unanswered = []
    chunks.forEach((chunk, at) => {
      const answer = answers[at]
      if (answer === undefined) unanswered.push(...chunk)
      else chunk.forEach((index, position) => void (results[index] = answer[position] as CallResult))
    })
  }
  await inPool(unanswered, concurrency, async (index) => {
    results[index] = await atBlock(client, block, () => single(index))
  })
  return results
}

/**
 * Each of `calls` as `eth_call` at `block` (a hex quantity `resolveBlock` gave), in input order; a call that
 * reverts is `{ ok: false }`, never a failure of the batch. Where the chain table has Multicall3 the calls go in
 * `aggregate3` requests of `chunk` calls with at most `concurrency` in flight; otherwise, and for a request
 * that Multicall3 cannot answer (it reverts, or has no code at that block), as single calls at the same block.
 * A reply that is not `aggregate3`'s is `upstream_error`; a node that keeps no state for `block` is `no_history`.
 */
export async function readMany(
  client: JsonRpcClient,
  chain: EvmChain,
  calls: readonly BatchCall[],
  block: string,
  options: ReadManyOptions = {},
): Promise<CallResult[]> {
  const single = async (index: number): Promise<CallResult> => {
    const { to, data } = calls[index] as BatchCall
    const answer = await callView(client, to, data, block)
    return answer.reverted ? { ok: false } : { ok: true, data: answer.data }
  }
  return readBatched(client, chain, calls, block, single, options)
}

function unreadableBalance(client: JsonRpcClient, address: string): ToolError {
  return new ToolError("upstream_error", `${client.name} did not answer the balance of ${address}; try again.`)
}

/**
 * The native balance of each of `addresses` at `block`, in input order, batched as `readMany` does: through
 * Multicall3's `getEthBalance`, else `eth_getBalance` at the same block. A balance that cannot be read fails the call.
 */
export async function nativeBalances(
  client: JsonRpcClient,
  chain: EvmChain,
  addresses: readonly string[],
  block: string,
  options: ReadManyOptions = {},
): Promise<bigint[]> {
  const to = chain.multicall ?? MULTICALL3_ADDRESS
  const calls = addresses.map((address) => ({ to, data: `0x${GET_ETH_BALANCE_SELECTOR}${addressWord(address)}` }))
  const single = async (index: number): Promise<CallResult> => {
    const balance = await nativeBalance(client, addresses[index] as string, block)
    return { ok: true, data: `0x${word(balance)}` }
  }
  const results = await readBatched(client, chain, calls, block, single, options)
  return results.map((result, index) => {
    const bytes = result.ok ? bytesOfHex(result.data) : undefined
    if (!bytes || bytes.length !== WORD_BYTES) throw unreadableBalance(client, addresses[index] as string)
    return readWord(bytes, 0)
  })
}
