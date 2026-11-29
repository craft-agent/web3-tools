import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { addressWord } from "./abi"
import { parseEvmAddress } from "./address"
import type { PinnedBlock } from "./block"
import { byNewestLog, mergeCoverage, scanLogs, type LogFilter, type ScanCoverage, type ScannedLog } from "./logs.scan"
import { ERC20_TOPICS, EVENT_TOPICS } from "./read.topics"

/** The most approvals whose current state is read. */
export const MAX_PAIRS = 100

/** Who may move what for an owner, as an approval event names it. */
export type ApprovalPair = { kind: "allowance" | "operator" | "permit2"; token: string; spender: string }

/** The pairs the logs name, newest event first, and what the scans covered. */
export type FoundPairs = {
  /** At most `MAX_PAIRS`. */
  pairs: ApprovalPair[]
  /** Pairs found beyond the cap, which are the oldest. */
  omitted: number
  coverage: ScanCoverage
  notRead: string[]
}

/** An address in a topic: the last 20 bytes. */
function addressOfTopic(topic: string): string {
  return parseEvmAddress(`0x${topic.slice(-40)}`)
}

function pairOf(kind: ApprovalPair["kind"], log: ScannedLog): ApprovalPair | undefined {
  if (kind === "permit2") {
    return log.topics.length === 4
      ? { kind, token: addressOfTopic(log.topics[2] as string), spender: addressOfTopic(log.topics[3] as string) }
      : undefined
  }
  const isApproval = kind === "allowance" ? log.topics.length === ERC20_TOPICS : log.topics.length >= ERC20_TOPICS
  return isApproval
    ? { kind, token: parseEvmAddress(log.address), spender: addressOfTopic(log.topics[2] as string) }
    : undefined
}

/**
 * The (token, spender) pairs `owner` approved in the last `blocks` blocks up to `block`, from three scans of the
 * approval logs, each of at most 24 requests: ERC-20 `Approval` (exactly 3 topics: ERC-721's has 4 and approves one
 * token, which is never read), `ApprovalForAll`, and, where `chain` holds Permit2 at `block`, Permit2's `Approval` and
 * `Permit` events from its own address. The pairs are kept once each, by their latest event, newest first.
 */
export async function findPairs(
  client: JsonRpcClient,
  chain: EvmChain,
  owner: string,
  block: PinnedBlock,
  blocks: number,
  permit2: string | undefined,
): Promise<FoundPairs> {
  const topic = `0x${addressWord(owner)}`
  const from = block.number - BigInt(blocks) + 1n
  const range = { from: from > 0n ? from : 0n, to: block.number }
  const filters: { kind: ApprovalPair["kind"]; label: string; filter: LogFilter }[] = [
    { kind: "allowance", label: "Approval logs", filter: { topics: [EVENT_TOPICS.approval, topic] } },
    { kind: "operator", label: "ApprovalForAll logs", filter: { topics: [EVENT_TOPICS.approvalForAll, topic] } },
    ...(permit2 === undefined
      ? []
      : [
          {
            kind: "permit2" as const,
            label: "Permit2 logs",
            filter: { address: permit2, topics: [[EVENT_TOPICS.permit2Approval, EVENT_TOPICS.permit2Permit], topic] },
          },
        ]),
  ]
  const scans = await Promise.all(filters.map(({ filter }) => scanLogs(client, filter, range)))
  const events = scans
    .flatMap((scan, index) =>
      scan.logs.flatMap((log) => {
        const pair = pairOf((filters[index] as (typeof filters)[number]).kind, log)
        return pair ? [{ pair, log }] : []
      }),
    )
    .sort((a, b) => byNewestLog(a.log, b.log))
  const kept = new Map<string, ApprovalPair>()
  for (const { pair } of events) {
    const key = `${pair.kind}:${pair.token}:${pair.spender}`
    if (!kept.has(key)) kept.set(key, pair)
  }
  const all = [...kept.values()]
  return {
    pairs: all.slice(0, MAX_PAIRS),
    omitted: Math.max(0, all.length - MAX_PAIRS),
    coverage: mergeCoverage(scans.map((scan) => scan.coverage)),
    notRead: scans.flatMap((scan, index) =>
      scan.failure === null ? [] : [`${(filters[index] as (typeof filters)[number]).label}: ${scan.failure}`],
    ),
  }
}
