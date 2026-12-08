import type { EvmChain } from "../chains/evm"
import { isoSeconds } from "../prices/format"
import type { JsonRpcClient } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import { quantityHex } from "./abi"
import { addressOrNull } from "./abi.sources.types"
import { isNativeLogEmitter } from "./native.log"
import { indexFailure, nextPageKey, servesInternal, servesTransferTime } from "./read.alchemy"
import type { ActivityCursor, CursorSide } from "./read.activity.cursor"
import { amountOf, directionOf, isPoisoning } from "./read.activity.items"
import { ACTIVITY_CATEGORIES, type ActivityItem } from "./read.activity.schema"
import { MAX_TOKEN_DECIMALS, notAnswer } from "./reads"

/** The entries one request of a direction asks for, whatever `limit` is, so a cursor stays valid when `limit` changes. */
const PAGE_SIZE = 100

const HEX = /^0x[0-9a-fA-F]*$/

const MS_PER_SECOND = 1000

const ASSET_TRANSFERS_METHOD = "alchemy_getAssetTransfers"

type Direction = "out" | "in"

/** One transfer of the index, which may hold several items (an ERC-1155 batch), and the ones it left out. */
type Entry = {
  block: bigint
  uniqueId: string
  items: ActivityItem[]
  poisoning: number
  /** A transfer to the address from itself, which the direction `out` lists: the direction `in` passes over it. */
  repeat: boolean
}

/** What one direction gave: the entries not yet listed, and the page key after the page it read. */
type Side = { entries: Entry[]; next: string | null }

/** What a page of activity from the index came to. */
export type IndexActivity = {
  items: ActivityItem[]
  poisoning: number
  cursor: ActivityCursor | null
  notRead: string[]
}

function hexNumber(value: unknown): bigint | null {
  return typeof value === "string" && HEX.test(value) && value.length > 2 ? BigInt(value) : null
}

function decimalsOf(value: unknown): number | null {
  const decimals = hexNumber(value)
  return decimals === null || decimals > BigInt(MAX_TOKEN_DECIMALS) ? null : Number(decimals)
}

function timeOf(metadata: unknown): string | null {
  return isPlainObject(metadata) && typeof metadata.blockTimestamp === "string"
    ? isoSeconds(Date.parse(metadata.blockTimestamp) / MS_PER_SECOND)
    : null
}

function rawContractOf(raw: Record<string, unknown>): Record<string, unknown> {
  return isPlainObject(raw.rawContract) ? raw.rawContract : {}
}

function itemsOf(chain: EvmChain, owner: string, raw: Record<string, unknown>, category: ActivityItem["category"]) {
  const from = addressOrNull(raw.from)
  const to = addressOrNull(raw.to)
  const contract = rawContractOf(raw)
  const isNative = category === "external" || category === "internal"
  const base = {
    hash: String(raw.hash),
    block: String(hexNumber(raw.blockNum)),
    time: timeOf(raw.metadata),
    category,
    direction: directionOf(owner, from, to),
    from,
    to,
    asset: isNative
      ? { address: null, symbol: chain.native.symbol }
      : { address: addressOrNull(contract.address), symbol: typeof raw.asset === "string" ? raw.asset : null },
  }
  const tokenId = hexNumber(raw.tokenId) ?? hexNumber(raw.erc721TokenId)
  const decimals = isNative ? chain.native.decimals : decimalsOf(contract.decimal)
  const value = hexNumber(contract.value)
  if (category === "erc1155" && Array.isArray(raw.erc1155Metadata) && raw.erc1155Metadata.length > 0) {
    return raw.erc1155Metadata.flatMap((entry): ActivityItem[] => {
      const id = isPlainObject(entry) ? hexNumber(entry.tokenId) : null
      const count = isPlainObject(entry) ? hexNumber(entry.value) : null
      return [
        { ...base, amount: count === null ? null : amountOf(count, null), token_id: id === null ? null : String(id) },
      ]
    })
  }
  const amount = category === "erc721" || value === null ? null : amountOf(value, decimals)
  return [{ ...base, amount, token_id: tokenId === null ? null : String(tokenId) }]
}

function entryOf(chain: EvmChain, client: JsonRpcClient, owner: string, direction: Direction, raw: unknown): Entry {
  const block = isPlainObject(raw) ? hexNumber(raw.blockNum) : null
  if (!isPlainObject(raw) || block === null || typeof raw.uniqueId !== "string" || typeof raw.hash !== "string") {
    throw notAnswer(client, ASSET_TRANSFERS_METHOD, "a transfer")
  }
  const category = ACTIVITY_CATEGORIES.find((known) => known === raw.category)
  if (category === undefined) throw notAnswer(client, ASSET_TRANSFERS_METHOD, "a transfer of a category asked for")
  const repeat = direction === "in" && addressOrNull(raw.from) === owner
  const emitter = rawContractOf(raw).address
  if (category === "erc20" && typeof emitter === "string" && isNativeLogEmitter(emitter)) {
    return { block, uniqueId: raw.uniqueId, items: [], poisoning: 0, repeat }
  }
  const items = itemsOf(chain, owner, raw, category)
  const kept = items.filter((item) => !isPoisoning(item))
  return { block, uniqueId: raw.uniqueId, items: kept, poisoning: items.length - kept.length, repeat }
}

/** One direction's page of the index, from `state`, with the entries `state` skips left out. */
async function readSide(
  client: JsonRpcClient,
  chain: EvmChain,
  owner: string,
  direction: Direction,
  state: CursorSide,
): Promise<Side> {
  const category = ACTIVITY_CATEGORIES.filter((name) => name !== "internal" || servesInternal(chain.key))
  const params = {
    fromBlock: "0x0",
    [direction === "out" ? "fromAddress" : "toAddress"]: owner,
    category,
    order: "desc",
    excludeZeroValue: false,
    maxCount: quantityHex(BigInt(PAGE_SIZE)),
    ...(servesTransferTime(chain.key) ? { withMetadata: true } : {}),
    ...(state.k === null ? {} : { pageKey: state.k }),
  }
  const reply = await client.call<unknown>(ASSET_TRANSFERS_METHOD, [params])
  if (!isPlainObject(reply) || !Array.isArray(reply.transfers)) {
    throw notAnswer(client, ASSET_TRANSFERS_METHOD, "a list of transfers")
  }
  const entries = reply.transfers.map((raw) => entryOf(chain, client, owner, direction, raw))
  return { entries: entries.slice(state.n), next: nextPageKey(reply) }
}

/** Where a direction resumes after `taken` of its `side` entries were passed over; `null` when it has no more. */
function resumeOf(state: CursorSide, side: Side, taken: number): CursorSide | null {
  if (taken < side.entries.length) return { k: state.k, n: state.n + taken }
  return side.next === null ? null : { k: side.next, n: 0 }
}

/**
 * One page of an address's transfers from Alchemy's index: its sent and received transfers (`order` newest first,
 * 100 entries a page of each), merged by block, never listing one transfer twice and never dropping one between
 * pages, since a cursor resumes each direction exactly where the last page stopped. A direction that failed adds
 * nothing and is named in `notRead`, and its resume point stays where it was; both failing throws the first failure.
 */
export async function indexActivity(
  client: JsonRpcClient,
  chain: EvmChain,
  owner: string,
  limit: number,
  from: Extract<ActivityCursor, { s: "alchemy" }> | undefined,
): Promise<IndexActivity> {
  const states: Record<Direction, CursorSide | null> = {
    out: from ? from.out : { k: null, n: 0 },
    in: from ? from.in : { k: null, n: 0 },
  }
  const directions = (["out", "in"] as const).filter((direction) => states[direction] !== null)
  const settled = await Promise.allSettled(
    directions.map((direction) => readSide(client, chain, owner, direction, states[direction] as CursorSide)),
  )
  const sides: Partial<Record<Direction, Side>> = {}
  const notRead: string[] = []
  const failed: unknown[] = []
  settled.forEach((result, index) => {
    const direction = directions[index] as Direction
    if (result.status === "fulfilled") sides[direction] = result.value
    else {
      failed.push(result.reason)
      notRead.push(`${direction === "out" ? "sent" : "received"} transfers: ${indexFailure(result.reason)}`)
    }
  })
  if (failed.length === directions.length && failed.length > 0) throw failed[0]
  const taken: Record<Direction, number> = { out: 0, in: 0 }
  const listed: Entry[] = []
  let count = 0
  let poisoning = 0
  for (;;) {
    // a direction whose page is used up but which has more cannot be merged past: its next entries may be newer
    const used = directions.some((direction) => {
      const side = sides[direction]
      return side !== undefined && taken[direction] >= side.entries.length && side.next !== null
    })
    if (used) break
    const heads = directions.flatMap((direction) => {
      const entry = sides[direction]?.entries[taken[direction]]
      return entry ? [{ direction, entry }] : []
    })
    const [head] = heads.sort((a, b) =>
      a.entry.block === b.entry.block ? (a.direction === "out" ? -1 : 1) : a.entry.block > b.entry.block ? -1 : 1,
    )
    if (!head) break
    if (!head.entry.repeat && count > 0 && count + head.entry.items.length > limit) break
    if (count >= limit) break
    taken[head.direction] += 1
    if (head.entry.repeat) continue
    listed.push(head.entry)
    poisoning += head.entry.poisoning
    count += head.entry.items.length
  }
  const next = (direction: Direction): CursorSide | null => {
    const state = states[direction]
    const side = sides[direction]
    return state === null ? null : side === undefined ? state : resumeOf(state, side, taken[direction])
  }
  const [out, inbound] = [next("out"), next("in")]
  const sorted = listed.sort((a, b) =>
    a.block === b.block ? (a.uniqueId < b.uniqueId ? -1 : a.uniqueId > b.uniqueId ? 1 : 0) : a.block > b.block ? -1 : 1,
  )
  return {
    items: sorted.flatMap((entry) => entry.items),
    poisoning,
    cursor: out === null && inbound === null ? null : { s: "alchemy", out, in: inbound },
    notRead,
  }
}
