import { ToolError, isAbortError } from "../errors"
import { RpcRefusal, type JsonRpcClient } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import { bytesOfHex, quantityHex } from "./abi"
import { HASH_PATTERN } from "./block"
import { notAnswer, parseQuantity } from "./reads"

/** Which logs to ask for: the emitting contracts, and each topic position's match (`null` any, an array any of them). */
export type LogFilter = { address?: string | string[]; topics: (string | string[] | null)[] }

/** The blocks to scan, both ends included. */
export type ScanRange = { from: bigint; to: bigint }

/** How a scan is bounded. */
export type ScanOptions = {
  /** The most blocks one request covers; defaults to 5 000. */
  chunk?: bigint
  /** The most requests the scan makes, those that were refused and split included; defaults to 24. */
  budget?: number
  /** Stops after the chunk that brings the logs to at least this many. */
  want?: number
}

/** One log of a node. `block` and `index` order it. */
export type ScannedLog = {
  address: string
  topics: string[]
  data: string
  block: bigint
  index: number
  hash: string
}

/** A run of blocks, both ends included, as decimal strings. */
export type BlockSpan = { from: string; to: string }

/** What a scan covered of the range it was given. */
export type ScanCoverage = {
  from_block: string
  to_block: string
  /** Whether every block of the range was read. */
  complete: boolean
  /** The runs of blocks that were not read, newest first. */
  unread_ranges: BlockSpan[]
  /** What ended the scan before the range was read: the budget of requests or the number of logs wanted; `null` otherwise. */
  stopped: "budget" | "want" | null
}

/** What a scan read: the logs newest first, what it covered, and the failure that ended it, if one did. */
export type ScanResult = { logs: ScannedLog[]; coverage: ScanCoverage; failure: string | null }

const DEFAULT_CHUNK = 5_000n
const DEFAULT_BUDGET = 24

const GET_LOGS_METHOD = "eth_getLogs"

/** The codes nodes refuse a range with when it holds too many logs or spans too many blocks. */
const TOO_LARGE_CODES: readonly number[] = [-32005]
const TOO_LARGE_MESSAGE =
  /query returned more than|block range|ranges? over|range is too large|limit exceeded|too many/i
const HTTP_TOO_LARGE = /HTTP 413/

/** Whether `error` is a node or gateway saying the range is too large to answer: a split range may be answered. */
function isTooLarge(error: unknown): boolean {
  if (error instanceof RpcRefusal)
    return TOO_LARGE_CODES.includes(error.rpc.code) || TOO_LARGE_MESSAGE.test(error.rpc.message)
  return error instanceof ToolError && HTTP_TOO_LARGE.test(error.message)
}

function logOf(client: JsonRpcClient, item: unknown): ScannedLog | undefined {
  if (
    !isPlainObject(item) ||
    typeof item.address !== "string" ||
    !Array.isArray(item.topics) ||
    !item.topics.every((topic) => typeof topic === "string" && HASH_PATTERN.test(topic)) ||
    bytesOfHex(item.data) === undefined ||
    typeof item.transactionHash !== "string"
  ) {
    throw notAnswer(client, GET_LOGS_METHOD, "a log")
  }
  if (item.removed === true) return undefined
  return {
    address: item.address.toLowerCase(),
    topics: (item.topics as string[]).map((topic) => topic.toLowerCase()),
    data: (item.data as string).toLowerCase(),
    block: parseQuantity(client, item.blockNumber, "a log's blockNumber"),
    index: Number(parseQuantity(client, item.logIndex, "a log's logIndex")),
    hash: item.transactionHash.toLowerCase(),
  }
}

/** The logs `filter` matches in `range`, newest first, with the block numbers the request names fixed. */
async function fetchLogs(client: JsonRpcClient, filter: LogFilter, range: ScanRange): Promise<ScannedLog[]> {
  const reply = await client.call<unknown>(GET_LOGS_METHOD, [
    {
      fromBlock: quantityHex(range.from),
      toBlock: quantityHex(range.to),
      ...(filter.address === undefined ? {} : { address: filter.address }),
      topics: filter.topics,
    },
  ])
  if (!Array.isArray(reply)) throw notAnswer(client, GET_LOGS_METHOD, "a list of logs")
  return reply.flatMap((item) => logOf(client, item) ?? []).sort(byNewestLog)
}

/** Orders logs newest first: the later block first, and within a block the higher log index. */
export function byNewestLog(a: Pick<ScannedLog, "block" | "index">, b: Pick<ScannedLog, "block" | "index">): number {
  return a.block === b.block ? b.index - a.index : a.block > b.block ? -1 : 1
}

/** `runs` newest first with those that touch merged, as spans of decimal strings. */
export function unreadSpans(runs: readonly ScanRange[]): BlockSpan[] {
  const merged: ScanRange[] = []
  for (const run of [...runs].sort((a, b) => (a.to > b.to ? -1 : a.to < b.to ? 1 : 0))) {
    const last = merged[merged.length - 1]
    if (last && run.to >= last.from - 1n) last.from = run.from < last.from ? run.from : last.from
    else merged.push({ ...run })
  }
  return merged.map(({ from, to }) => ({ from: String(from), to: String(to) }))
}

function spanRange(span: BlockSpan): ScanRange {
  return { from: BigInt(span.from), to: BigInt(span.to) }
}

/** One coverage for scans of the same range: complete when each is, unread wherever any was not read, stopped by the first reason. */
export function mergeCoverage(coverages: readonly ScanCoverage[]): ScanCoverage {
  const [first] = coverages
  if (!first) throw new ToolError("internal_error", "There is no scan to merge.")
  const unread = unreadSpans(coverages.flatMap((coverage) => coverage.unread_ranges.map(spanRange)))
  return {
    from_block: first.from_block,
    to_block: first.to_block,
    complete: unread.length === 0,
    unread_ranges: unread,
    stopped: coverages.find((coverage) => coverage.stopped !== null)?.stopped ?? null,
  }
}

/**
 * The logs `filter` matches in `range`, newest first, read chunk by chunk from `range.to` (a block the caller
 * pinned) down, every request naming its `fromBlock` and `toBlock` as numbers. A range the node refuses as too
 * large (code -32005, HTTP 413, or a message about too many results or too large a block range) is split in halves,
 * newest first, and tried again within the budget; a single block that is refused, and any other failure, ends the
 * scan with what was read kept and the rest named unread: a scan that stopped says so and never reads as an
 * answer. The budget and `want` end it too (`stopped`); `failure` carries a failure's message.
 */
export async function scanLogs(
  client: JsonRpcClient,
  filter: LogFilter,
  range: ScanRange,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const chunk = options.chunk ?? DEFAULT_CHUNK
  const budget = options.budget ?? DEFAULT_BUDGET
  if (chunk < 1n || !Number.isSafeInteger(budget) || budget < 1) {
    throw new ToolError("internal_error", "The chunk and the budget of a log scan must be at least 1.")
  }
  const logs: ScannedLog[] = []
  const pending: ScanRange[] = []
  const failed: ScanRange[] = []
  let next = range.to
  let requests = 0
  let stopped: ScanCoverage["stopped"] = null
  let failure: string | null = null
  while ((pending.length > 0 || next >= range.from) && failure === null) {
    if (options.want !== undefined && logs.length >= options.want) {
      stopped = "want"
      break
    }
    if (requests >= budget) {
      stopped = "budget"
      break
    }
    let current = pending.pop()
    if (!current) {
      const from = next - chunk + 1n > range.from ? next - chunk + 1n : range.from
      current = { from, to: next }
      next = from - 1n
    }
    requests += 1
    try {
      logs.push(...(await fetchLogs(client, filter, current)))
    } catch (error) {
      if (isAbortError(error) || !(error instanceof ToolError)) throw error
      if (isTooLarge(error) && current.to > current.from) {
        const middle = current.from + (current.to - current.from) / 2n
        pending.push({ from: current.from, to: middle }, { from: middle + 1n, to: current.to })
        continue
      }
      failed.push(current)
      failure = `${error.code}: ${error.message}`
    }
  }
  const unread = [...failed, ...pending, ...(next >= range.from ? [{ from: range.from, to: next }] : [])]
  return {
    logs,
    coverage: {
      from_block: String(range.from),
      to_block: String(range.to),
      complete: unread.length === 0,
      unread_ranges: unreadSpans(unread),
      stopped,
    },
    failure,
  }
}
