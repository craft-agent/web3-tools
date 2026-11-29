import { ToolError, isAbortError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import { addressOrNull } from "./abi.sources.types"
import { notAnswer } from "./reads"

/** The chains whose Alchemy serves `internal` transfers (https://www.alchemy.com/docs/data/transfers-api/transfers-endpoints/alchemy-get-asset-transfers). */
const INTERNAL_TRANSFER_CHAINS: readonly string[] = ["ethereum", "polygon", "base", "bnb", "avalanche"]

/** The chains whose Alchemy gives a transfer's block time with `withMetadata` (the same page: Ethereum, Base, Polygon, Arbitrum, Optimism). */
const TRANSFER_METADATA_CHAINS: readonly string[] = ["ethereum", "base", "polygon", "arbitrum", "optimism"]

/** Alchemy's `alchemy_getTokenBalances` takes at most this many entries per page. */
const TOKEN_PAGE_SIZE = 100

/** The most token contracts an index read lists. */
export const MAX_INDEXED_TOKENS = 500

/** Whether the client reaches the chain through Alchemy, which keeps the token and transfer indexes. */
export function hasIndex(client: JsonRpcClient): boolean {
  return client.provider === "alchemy"
}

/** Whether Alchemy serves `internal` transfers on the chain with this key. */
export function servesInternal(chainKey: string): boolean {
  return INTERNAL_TRANSFER_CHAINS.includes(chainKey)
}

/** Whether Alchemy gives block times on the chain with this key. */
export function servesTransferTime(chainKey: string): boolean {
  return TRANSFER_METADATA_CHAINS.includes(chainKey)
}

/** The page key of a reply, which is absent, `null` or empty on the last page. */
export function nextPageKey(reply: Record<string, unknown>): string | null {
  return typeof reply.pageKey === "string" && reply.pageKey !== "" ? reply.pageKey : null
}

/** The message of a failure an index read gives up on; a cancellation and anything that is no `ToolError` is thrown on. */
export function indexFailure(error: unknown): string {
  if (isAbortError(error) || !(error instanceof ToolError)) throw error
  return `${error.code}: ${error.message}`
}

/** The token contracts an index lists for an address, and how the listing ended. */
export type IndexedTokens = {
  contracts: string[]
  /** The index holds more contracts than were listed. */
  more: boolean
  /** The failure that ended the listing early, which leaves `contracts` partial; `null` when it ended as it should. */
  failure: string | null
}

type Page = { contracts: string[]; next: string | null }

async function tokenPage(client: JsonRpcClient, owner: string, pageKey: string | null): Promise<Page> {
  const method = "alchemy_getTokenBalances"
  const options = { maxCount: TOKEN_PAGE_SIZE, ...(pageKey === null ? {} : { pageKey }) }
  const reply = await client.call<unknown>(method, [owner, "erc20", options])
  if (!isPlainObject(reply) || !Array.isArray(reply.tokenBalances)) throw notAnswer(client, method, "token balances")
  const contracts = reply.tokenBalances.flatMap((entry) => {
    const address = isPlainObject(entry) ? addressOrNull(entry.contractAddress) : null
    return address === null ? [] : [address]
  })
  return { contracts, next: nextPageKey(reply) }
}

/**
 * The ERC-20 contracts Alchemy's index lists for `owner` (`alchemy_getTokenBalances`, 100 a page, up to 500 in all;
 * more is `more`). The balances it gives are not used: the caller reads them at its own block. A page that fails ends
 * the listing with what was read and `failure` saying why, so fewer tokens never pass for all of them.
 */
export async function indexedTokens(client: JsonRpcClient, owner: string): Promise<IndexedTokens> {
  const contracts: string[] = []
  let pageKey: string | null = null
  for (;;) {
    let page: Page
    try {
      page = await tokenPage(client, owner, pageKey)
    } catch (error) {
      return { contracts, more: false, failure: indexFailure(error) }
    }
    const room = MAX_INDEXED_TOKENS - contracts.length
    contracts.push(...page.contracts.slice(0, room))
    if (page.contracts.length > room || (contracts.length >= MAX_INDEXED_TOKENS && page.next !== null)) {
      return { contracts, more: true, failure: null }
    }
    if (page.next === null) return { contracts, more: false, failure: null }
    pageKey = page.next
  }
}
