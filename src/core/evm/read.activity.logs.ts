import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { addressWord } from "./abi"
import { parseEvmAddress } from "./address"
import { byNewestLog, mergeCoverage, scanLogs, type LogFilter, type ScanCoverage, type ScannedLog } from "./logs.scan"
import { isNativeTransferLog } from "./native.log"
import { amountOf, directionOf, isPoisoning } from "./read.activity.items"
import type { ActivityItem } from "./read.activity.schema"
import { EVENT_TOPICS } from "./read.topics"
import { readTokenLabels, type TokenLabel } from "./read.token.facts"
import { transferEvents, type TransferEvent } from "./read.transaction.logs"
import { LATEST_BLOCK } from "./reads"

/** The blocks one page of a log scan reads. */
const WINDOW_BLOCKS = 50_000n

/** The most tokens whose symbol and decimals are read; the rest of the amounts are raw. */
const MAX_LABELLED = 15

/** What a page of activity from the logs came to. */
export type LogActivity = {
  items: ActivityItem[]
  /** Transfers read that are neither listed nor reachable through the cursor. */
  omitted: number
  poisoning: number
  /** The block the next page scans down from; `null` when the scan reached block 0. */
  nextTo: bigint | null
  coverage: ScanCoverage
  notRead: string[]
}

/** A transfer a log says, with where it sits and the amount it moves. */
type Transfer = { block: bigint; item: ActivityItem; raw: bigint | null }

function filtersOf(owner: string): LogFilter[] {
  const topic = `0x${addressWord(owner)}`
  const batches = [EVENT_TOPICS.transferSingle, EVENT_TOPICS.transferBatch]
  return [
    { topics: [EVENT_TOPICS.transfer, topic] },
    { topics: [EVENT_TOPICS.transfer, null, topic] },
    { topics: [batches, null, topic] },
    { topics: [batches, null, null, topic] },
  ]
}

function transferOf(event: TransferEvent, block: bigint, hash: string, owner: string): Transfer[] {
  if ("holder" in event) return []
  const { token, from, to } = event
  const category = event.kind
  const raw = event.kind === "erc721" ? null : event.amount
  const item: ActivityItem = {
    hash,
    block: String(block),
    time: null,
    category,
    direction: directionOf(owner, from, to),
    from,
    to,
    asset: { address: token, symbol: null },
    amount: raw === null ? null : amountOf(raw, null),
    token_id: event.kind === "erc20" ? null : String(event.tokenId),
  }
  return [{ block, item, raw }]
}

/** The transfers the logs say, newest first, and how many logs said none. */
function transfersOf(logs: readonly ScannedLog[], owner: string): { transfers: Transfer[]; undecoded: number } {
  const transfers: Transfer[] = []
  let undecoded = 0
  for (const log of logs) {
    const events = transferEvents([
      { index: log.index, address: parseEvmAddress(log.address), topics: log.topics, data: log.data },
    ])
    if (events.length === 0) undecoded += 1
    for (const event of events) transfers.push(...transferOf(event, log.block, log.hash, owner))
  }
  return { transfers, undecoded }
}

/** The logs of the scans, each listed once, newest first. */
function mergedLogs(scans: readonly { logs: readonly ScannedLog[] }[]): ScannedLog[] {
  const seen = new Set<string>()
  return scans
    .flatMap((scan) => scan.logs)
    .filter((log) => {
      const key = `${log.hash}:${log.index}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort(byNewestLog)
}

/** The newest block every scan read down to: transfers below it are only partly known. */
function readFloor(coverage: ScanCoverage, from: bigint): bigint {
  const [newestUnread] = coverage.unread_ranges
  return newestUnread === undefined ? from : BigInt(newestUnread.to) + 1n
}

/**
 * Cuts the transfers (newest first) at `limit` on a block boundary, so the next page, which scans from `nextTo`
 * down, misses none and repeats none. One block holding more than `limit` is listed in part and the rest counted.
 */
function cut(
  clean: readonly Transfer[],
  limit: number,
  floor: bigint,
): { listed: Transfer[]; nextTo: bigint; omitted: number } {
  if (clean.length <= limit) return { listed: [...clean], nextTo: floor - 1n, omitted: 0 }
  const head = clean.slice(0, limit)
  const last = (head[head.length - 1] as Transfer).block
  if ((clean[limit] as Transfer).block !== last) return { listed: head, nextTo: last - 1n, omitted: 0 }
  const above = head.filter((transfer) => transfer.block > last)
  if (above.length > 0) return { listed: above, nextTo: last, omitted: 0 }
  return {
    listed: head,
    nextTo: last - 1n,
    omitted: clean.filter((transfer) => transfer.block === last).length - limit,
  }
}

function labelled(transfer: Transfer, labels: ReadonlyMap<string, TokenLabel>): ActivityItem {
  const { item, raw } = transfer
  const label = labels.get(item.asset.address as string)
  if (label === undefined) return item
  const decimals = item.category === "erc20" ? label.decimals : null
  return {
    ...item,
    asset: { address: item.asset.address, symbol: label.symbol },
    amount: raw === null ? null : amountOf(raw, decimals),
  }
}

/**
 * A page of an address's transfers from the Transfer logs of `WINDOW_BLOCKS` blocks ending at `to`, newest first:
 * ERC-20 and ERC-721 `Transfer` and ERC-1155 `TransferSingle` and `TransferBatch`, each a scan of at most 24 requests
 * that stops when it has `limit` logs. The page is cut on a block boundary at `limit`, and what lies below the newest
 * block every scan read down to is left for the next page. A chain's own log of a native transfer is left out, not
 * read as a token's. Native and internal transfers are not read from logs, and block times are not read; the symbols
 * and decimals of the first 15 tokens are read at the latest block.
 */
export async function logActivity(
  client: JsonRpcClient,
  chain: EvmChain,
  owner: string,
  to: bigint,
  limit: number,
): Promise<LogActivity> {
  const range = { from: to + 1n > WINDOW_BLOCKS ? to - WINDOW_BLOCKS + 1n : 0n, to }
  const scans = await Promise.all(filtersOf(owner).map((filter) => scanLogs(client, filter, range, { want: limit })))
  const coverage = mergeCoverage(scans.map((scan) => scan.coverage))
  const floor = readFloor(coverage, range.from)
  const eligible = mergedLogs(scans).filter((log) => log.block >= floor && !isNativeTransferLog(log))
  const { transfers, undecoded } = transfersOf(eligible, owner)
  const clean = transfers.filter((transfer) => !isPoisoning(transfer.item))
  const { listed, nextTo, omitted } = cut(clean, limit, floor)
  const poisoning = transfers.filter((transfer) => isPoisoning(transfer.item) && transfer.block > nextTo).length
  const tokens = [...new Set(listed.map((transfer) => transfer.item.asset.address as string))]
  const labelledTokens = tokens.slice(0, MAX_LABELLED)
  const labels = new Map(
    (await readTokenLabels(client, chain, labelledTokens, LATEST_BLOCK)).map((label, index) => [
      labelledTokens[index] as string,
      label,
    ]),
  )
  const failures = [...new Set(scans.flatMap((scan) => (scan.failure === null ? [] : [scan.failure])))]
  return {
    items: listed.map((transfer) => labelled(transfer, labels)),
    omitted,
    poisoning,
    nextTo: nextTo >= 0n ? nextTo : null,
    coverage,
    notRead: [
      "native_transfers",
      "internal_transfers",
      "block_times",
      ...failures.map((failure) => `transfer logs: ${failure}`),
      ...(tokens.length > MAX_LABELLED ? [`symbols and decimals of ${tokens.length - MAX_LABELLED} tokens`] : []),
      ...(undecoded > 0 ? [`${undecoded} logs with a Transfer topic that are not a standard transfer`] : []),
    ],
  }
}
