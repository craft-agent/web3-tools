import { isPlainObject } from "../rpc/mask"
import type { FakeRpcAnswer } from "../rpc/testing"
import { MEMO_PROGRAMS } from "./decode.known"
import { invalidParams } from "./testing.cluster.answers"
import { blockTimeAt, recordJson, unsupportedVersionRefusal, type FakeTransactionInit } from "./testing.cluster.history"

/** An asset Helius's index lists for an owner. */
export type FakeAsset = {
  id: string
  /** Helius's `interface`; `V1_NFT` by default. */
  interface?: string
  name?: string
  /** The verified collection's address. */
  collection?: string
  compressed?: boolean
}

/** The most assets a page of `getAssetsByOwner` holds. */
const MAX_ASSETS_PER_PAGE = 1000

/** The most transactions a page of `getTransactionsForAddress` or signatures of `getSignaturesForAddress` holds. */
const MAX_PER_PAGE = 1000

/** The host Helius answers on: only a client made with its key reaches it. */
const HELIUS_HOST = "helius-rpc.com"

/** Whether `url` is one a client made with a Helius key calls. */
export function isHeliusUrl(url: string): boolean {
  return new URL(url).hostname.endsWith(HELIUS_HOST)
}

function accountsOf(init: FakeTransactionInit): string[] {
  const loaded = init.meta.loadedAddresses
  return [...init.message.staticKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])]
}

function changesTokensOf(init: FakeTransactionInit, address: string): boolean {
  const balances = [...(init.meta.preTokenBalances ?? []), ...(init.meta.postTokenBalances ?? [])]
  return balances.some(({ owner }) => owner === address)
}

/** The transactions that name `address` (and, for Helius's `balanceChanged`, those that change a token balance it owns), newest first. */
function involving(history: readonly FakeTransactionInit[], address: string, withTokens: boolean) {
  return history
    .map((init, order) => ({ init, order }))
    .filter(({ init }) => accountsOf(init).includes(address) || (withTokens && changesTokensOf(init, address)))
    .sort((a, b) => (a.init.slot === b.init.slot ? b.order - a.order : a.init.slot > b.init.slot ? -1 : 1))
    .map(({ init }) => init)
}

/** The memo the node lists: each Memo instruction's text with its length in brackets. */
function memoOf(init: FakeTransactionInit): string | null {
  const memos = init.message.instructions.flatMap(({ programIndex, data }) =>
    MEMO_PROGRAMS.includes(init.message.staticKeys[programIndex] as string)
      ? [`[${data.length}] ${new TextDecoder().decode(data)}`]
      : [],
  )
  return memos.length === 0 ? null : memos.join("; ")
}

function limitOf(config: Record<string, unknown>): number {
  return typeof config.limit === "number" ? Math.min(config.limit, MAX_PER_PAGE) : MAX_PER_PAGE
}

/**
 * What `getSignaturesForAddress` answers for `[address, { limit, before }]`: the signatures of the transactions that
 * name the address, newest first, after `before` when it is given.
 */
export function signaturesForAddress(
  history: readonly FakeTransactionInit[],
  [address, config]: unknown[],
): FakeRpcAnswer {
  const options = isPlainObject(config) ? config : {}
  const all = involving(history, String(address), false)
  const start =
    typeof options.before === "string" ? all.findIndex(({ signature }) => signature === options.before) + 1 : 0
  return {
    result: all.slice(start, start + limitOf(options)).map((init) => ({
      signature: init.signature,
      slot: Number(init.slot),
      err: init.meta.err ?? null,
      memo: memoOf(init),
      blockTime: init.blockTime ?? blockTimeAt(init.slot),
      confirmationStatus: "finalized",
    })),
  }
}

/** The offset a `paginationToken` (`slot:position`) holds; 0 for none. */
function positionOf(token: unknown): number {
  const position = typeof token === "string" ? Number(token.split(":")[1]) : 0
  return Number.isInteger(position) && position >= 0 ? position : 0
}

/**
 * What Helius's `getTransactionsForAddress` answers for `[address, config]` in full, newest first: `data` holds the
 * records, each with its slot, time and index in its block, and `paginationToken` is `slot:position` while more follow,
 * else `null`. Only `transactionDetails: "full"` in `json` and `sortOrder: "desc"` are served.
 */
export function transactionsForAddress(
  history: readonly FakeTransactionInit[],
  [address, config]: unknown[],
): FakeRpcAnswer {
  const options = isPlainObject(config) ? config : {}
  if (options.transactionDetails !== "full" || options.encoding !== "json" || options.sortOrder !== "desc") {
    return invalidParams("The fake serves getTransactionsForAddress in full, as json, newest first only.")
  }
  const all = involving(history, String(address), true)
  const start = positionOf(options.paginationToken)
  const page = all.slice(start, start + limitOf(options))
  const refusal = unsupportedVersionRefusal(page, options)
  if (refusal !== undefined) return refusal
  const next = all[start + page.length]
  return {
    result: {
      data: page.map((init, index) => ({
        slot: Number(init.slot),
        transactionIndex: start + index,
        blockTime: init.blockTime ?? blockTimeAt(init.slot),
        ...recordJson(init),
      })),
      paginationToken: next === undefined ? null : `${next.slot}:${start + page.length}`,
    },
  }
}

/**
 * What Helius's `getAssetsByOwner` answers for `{ ownerAddress, page, limit, options }`: the owner's assets of the page
 * (1-based), with the slot its index is complete up to.
 */
export function assetsByOwner(
  assets: ReadonlyMap<string, readonly FakeAsset[]>,
  indexedSlot: bigint,
  params: unknown,
): FakeRpcAnswer {
  if (!isPlainObject(params) || typeof params.ownerAddress !== "string") {
    return invalidParams("The fake takes the named parameters of getAssetsByOwner.")
  }
  const page = typeof params.page === "number" ? params.page : 1
  const limit = typeof params.limit === "number" ? params.limit : MAX_ASSETS_PER_PAGE
  if (page < 1 || limit < 1 || limit > MAX_ASSETS_PER_PAGE) return invalidParams("Invalid request parameters.")
  const owner = params.ownerAddress
  const items = (assets.get(owner) ?? []).slice((page - 1) * limit, page * limit).map((asset) => ({
    interface: asset.interface ?? "V1_NFT",
    id: asset.id,
    content: { json_uri: "", metadata: asset.name === undefined ? {} : { name: asset.name } },
    grouping: asset.collection === undefined ? [] : [{ group_key: "collection", group_value: asset.collection }],
    compression: { compressed: asset.compressed ?? false },
    ownership: { owner },
  }))
  return { result: { last_indexed_slot: Number(indexedSlot), total: items.length, limit, page, items } }
}

/** The error a node answers for a method it does not have, as the fake does for an unknown one. */
export const METHOD_NOT_FOUND: FakeRpcAnswer = { error: { code: -32601, message: "Method not found" } }
