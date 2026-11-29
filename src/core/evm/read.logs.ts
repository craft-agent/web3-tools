import type { z } from "zod"
import { evmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { bytesOfHex } from "./abi"
import { decodeEventLog } from "./abi.decode"
import { cutHex } from "./abi.json"
import { canonicalSignature, itemTopic, parseSignature } from "./abi.signature"
import type { SourceDeps } from "./abi.sources.types"
import type { AbiItem } from "./abi.types"
import { HASH_PATTERN, resolveBlock } from "./block"
import { byNewestLog, scanLogs, type ScannedLog } from "./logs.scan"
import { resolveContractAbi, type MergedAbiItem } from "./proxy"
import { resolvedAbiSummary } from "./read.decode"
import type { logsSchema } from "./read.logs.schema"
import { boundedCount, required, resolveSubject } from "./read.subject"
import { LATEST_BLOCK } from "./reads"

/** What `logs` takes: the contract, the event, the block range (numbers) and how many logs to return. */
export type LogsArgs = {
  chain?: string
  address?: string
  event?: string
  from_block?: number
  to_block?: number
  limit?: number
}

type LogsResult = z.output<typeof logsSchema>

/** The most blocks one `logs` call reads. */
export const MAX_LOG_BLOCKS = 50_000

/** Without `from_block`, this many blocks are read, ending at `to_block`. */
const DEFAULT_WINDOW = 1_000n

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200

/** How many logs are decoded at once; a log no ABI knows asks the signature database. */
const DECODE_BATCH = 8

/** The event the logs are filtered to: its first topic, and its item when it was given as a signature. */
type EventFilter = { topic0: string; item?: AbiItem }

function eventFilter(text: string): EventFilter {
  if (HASH_PATTERN.test(text)) return { topic0: text.toLowerCase() }
  const item = parseSignature(text, "event")
  if (item.type !== "event")
    throw new ToolError("invalid_argument", "`event` must be an event signature or a topic hash.")
  if (item.anonymous) {
    throw new ToolError("invalid_argument", "An anonymous event has no first topic to filter by; leave `event` out.")
  }
  return { topic0: itemTopic(item), item }
}

function checkRange(from: bigint, to: bigint): void {
  if (from > to) {
    throw new ToolError("invalid_argument", `\`from_block\` ${from} is above \`to_block\` ${to}; the range is empty.`)
  }
  if (to - from + 1n > BigInt(MAX_LOG_BLOCKS)) {
    throw new ToolError(
      "invalid_argument",
      `The range ${from} to ${to} spans ${to - from + 1n} blocks; at most ${MAX_LOG_BLOCKS} blocks can be read in one call. Narrow it with \`from_block\` and \`to_block\`.`,
    )
  }
}

async function decoded(
  log: ScannedLog,
  abi: readonly MergedAbiItem[],
  deps: SourceDeps,
): Promise<LogsResult["events"][number]> {
  const { topics, data } = log
  const { decoding, signatures } =
    topics.length === 0
      ? { decoding: { source: "unknown" as const }, signatures: "not_needed" as const }
      : await decodeEventLog(topics, data, { abi, deps })
  const bytes = bytesOfHex(data) as Uint8Array
  const raw = decoding.source === "unknown" ? cutHex(bytes) : undefined
  return {
    block: String(log.block),
    transaction: log.hash,
    index: log.index,
    decoding,
    signatures,
    ...(raw === undefined
      ? {}
      : { topics, data: raw.hex, ...(raw.cutFrom === undefined ? {} : { truncated_from: raw.cutFrom }) }),
  }
}

/**
 * The logs a contract emitted over at most 50 000 blocks ending at `to_block` (default the latest block, resolved
 * once; `from_block` defaults to 999 blocks before it), newest first, at most `limit` (default 50, at most 200),
 * optionally of one event given as a signature or a topic hash. Each is decoded through the contract's verified ABI
 * at `to_block` (the implementation's merged in, and the signature given as `event`), then known standards, then the
 * signature database's guesses. The coverage names every block range the scan did not read and the failure that
 * ended it; `events_more` says the scan stopped at `limit`. A range that is empty or wider than the cap is
 * `invalid_argument`.
 */
export async function readLogs(args: LogsArgs, ctx: ToolContext, deps: RpcDeps): Promise<LogsResult> {
  const chain = evmChain(required(args.chain, "chain", "logs"))
  const limit = boundedCount(args.limit, DEFAULT_LIMIT, MAX_LIMIT, "limit", "logs")
  const wanted = args.event === undefined ? undefined : eventFilter(args.event)
  if (args.from_block !== undefined && args.to_block !== undefined) {
    checkRange(BigInt(args.from_block), BigInt(args.to_block))
  }
  const options = { ...deps, signal: ctx.signal }
  const { address, ens } = await resolveSubject(required(args.address, "address", "logs"), chain, options)
  const client = evmClient(chain, options)
  const pinned = await resolveBlock(client, args.to_block ?? LATEST_BLOCK)
  const to = pinned.number
  const from =
    args.from_block === undefined ? (to >= DEFAULT_WINDOW ? to - DEFAULT_WINDOW + 1n : 0n) : BigInt(args.from_block)
  checkRange(from, to)
  const [resolved, scan] = await Promise.all([
    resolveContractAbi(chain, client, address, pinned, options),
    scanLogs(client, { address, topics: wanted ? [wanted.topic0] : [] }, { from, to }, { want: limit }),
  ])
  const abi = wanted?.item
    ? [{ item: wanted.item, origin: "contract" as const, notice: null }, ...resolved.abi]
    : resolved.abi
  const found = [...scan.logs].sort(byNewestLog)
  const events: LogsResult["events"] = []
  const listed = found.slice(0, limit)
  for (let start = 0; start < listed.length; start += DECODE_BATCH) {
    events.push(
      ...(await Promise.all(listed.slice(start, start + DECODE_BATCH).map((log) => decoded(log, abi, options)))),
    )
  }
  return {
    chain: chain.key,
    address,
    ens,
    event: wanted ? { signature: wanted.item ? canonicalSignature(wanted.item) : null, topic0: wanted.topic0 } : null,
    coverage: { ...scan.coverage, failure: scan.failure },
    events,
    events_more: found.length > limit || scan.coverage.stopped === "want",
    abi: resolvedAbiSummary(resolved),
  }
}
