import type { FakeRpcAnswer } from "../rpc/testing"
import { quantityHex, word } from "./abi"
import { nodeError } from "./testing.answers"
import { addressKey } from "./testing.contracts"

/** A token balance of the fake Alchemy index; `error` makes the entry one Alchemy could not read. */
export type FakeAlchemyToken = { contract: string; balance?: bigint; error?: string }

/** A transfer of the fake Alchemy index, in the units the chain moved. `value` is the whole amount (wei, a token's smallest unit). */
export type FakeAlchemyTransfer = {
  block: bigint
  hash: string
  from: string
  to: string | null
  category: "external" | "internal" | "erc20" | "erc721" | "erc1155"
  value?: bigint
  /** The decimals Alchemy knows for the token; absent for a token it does not know. */
  decimals?: number
  asset?: string | null
  contract?: string
  tokenId?: bigint
  /** An ERC-1155 transfer's `[tokenId, value]` entries. */
  entries?: [bigint, bigint][]
  /** The block's time, which Alchemy gives with `withMetadata` where it serves it (ISO 8601). */
  time?: string
  uniqueId?: string
}

/** When a method of the fake Alchemy fails: every call after the first `after` ones answers `answer`. */
export type FakeAlchemyFailure = { after: number; answer: FakeRpcAnswer }

type Params = readonly unknown[]

const DEFAULT_MAX_COUNT = 100
const DEFAULT_TRANSFERS_MAX_COUNT = 1000
const FIRST_PAGE = 0
const DECIMAL_NATIVE = 18

function pageOf<T>(items: readonly T[], key: unknown, count: number): { page: T[]; pageKey: string | undefined } {
  const start = typeof key === "string" && key !== "" ? Number(key) : FIRST_PAGE
  const end = start + count
  return { page: items.slice(start, end), pageKey: end < items.length ? String(end) : undefined }
}

function hexOf(value: bigint): string {
  return `0x${word(value)}`
}

/**
 * A stand-in for Alchemy's token and transfer indexes on a fake chain: `alchemy_getTokenBalances` and
 * `alchemy_getAssetTransfers` with their page keys (the offset of the next page) and the page size a test sets,
 * and a failure from the nth call on. A fake chain answers them only where the chain has an Alchemy network.
 */
export class FakeAlchemy {
  /** The most entries one page of token balances holds, whatever `maxCount` says. */
  tokenPageSize: number | undefined
  /** The most entries one page of transfers holds, whatever `maxCount` says. */
  transferPageSize: number | undefined
  /** Fails a method from its `after + 1`th call on. */
  readonly failures = new Map<string, FakeAlchemyFailure>()
  readonly #tokens = new Map<string, FakeAlchemyToken[]>()
  readonly #transfers: FakeAlchemyTransfer[] = []
  readonly #calls = new Map<string, number>()

  /** Lists `tokens` as what the index holds for `owner`. */
  addTokens(owner: string, ...tokens: FakeAlchemyToken[]): this {
    this.#tokens.set(addressKey(owner), [...(this.#tokens.get(addressKey(owner)) ?? []), ...tokens])
    return this
  }

  /** Adds a transfer to the index. */
  addTransfer(transfer: FakeAlchemyTransfer): this {
    this.#transfers.push(transfer)
    return this
  }

  /** The handlers of the two methods, keyed by name. */
  handlers(): Record<string, (params: Params) => FakeRpcAnswer> {
    return {
      alchemy_getTokenBalances: (params) => this.#serve("alchemy_getTokenBalances", () => this.#balances(params)),
      alchemy_getAssetTransfers: (params) =>
        this.#serve("alchemy_getAssetTransfers", () => this.#assetTransfers(params)),
    }
  }

  #serve(method: string, answer: () => FakeRpcAnswer): FakeRpcAnswer {
    const calls = (this.#calls.get(method) ?? 0) + 1
    this.#calls.set(method, calls)
    const failure = this.failures.get(method)
    return failure && calls > failure.after ? failure.answer : answer()
  }

  #balances([owner, , options]: Params): FakeRpcAnswer {
    const { pageKey, maxCount } = (options ?? {}) as { pageKey?: unknown; maxCount?: number }
    const count = Math.min(maxCount ?? DEFAULT_MAX_COUNT, this.tokenPageSize ?? Infinity)
    const { page, pageKey: next } = pageOf(this.#tokens.get(addressKey(String(owner))) ?? [], pageKey, count)
    return {
      result: {
        address: owner,
        tokenBalances: page.map(({ contract, balance, error }) => ({
          contractAddress: contract.toLowerCase(),
          tokenBalance: error === undefined ? hexOf(balance ?? 0n) : null,
          error: error ?? null,
        })),
        ...(next === undefined ? {} : { pageKey: next }),
      },
    }
  }

  #assetTransfers([request]: Params): FakeRpcAnswer {
    const params = (request ?? {}) as {
      fromAddress?: string
      toAddress?: string
      category?: string[]
      order?: string
      maxCount?: string
      pageKey?: unknown
      withMetadata?: boolean
      excludeZeroValue?: boolean
    }
    if (params.fromAddress === undefined && params.toAddress === undefined) return nodeError("no address to look for")
    const wanted = this.#transfers
      .filter((transfer) => params.category?.includes(transfer.category) ?? true)
      .filter(
        (transfer) => params.fromAddress === undefined || addressKey(transfer.from) === addressKey(params.fromAddress),
      )
      .filter(
        (transfer) => params.toAddress === undefined || addressKey(transfer.to ?? "") === addressKey(params.toAddress),
      )
      .filter((transfer) => params.excludeZeroValue !== true || transfer.value !== 0n)
    const ordered = [...wanted].sort((a, b) =>
      a.block === b.block ? 0 : a.block < b.block === (params.order !== "desc") ? -1 : 1,
    )
    const count = Math.min(
      params.maxCount === undefined ? DEFAULT_TRANSFERS_MAX_COUNT : Number(params.maxCount),
      this.transferPageSize ?? Infinity,
    )
    const { page, pageKey } = pageOf(ordered, params.pageKey, count)
    return {
      result: {
        transfers: page.map((transfer, index) => this.#transferObject(transfer, index, params.withMetadata === true)),
        pageKey: pageKey ?? "",
      },
    }
  }

  #transferObject(transfer: FakeAlchemyTransfer, index: number, withMetadata: boolean): Record<string, unknown> {
    const native = transfer.category === "external" || transfer.category === "internal"
    const decimals = native ? DECIMAL_NATIVE : transfer.decimals
    const value = transfer.value
    return {
      blockNum: quantityHex(transfer.block),
      uniqueId: transfer.uniqueId ?? `${transfer.hash}:${transfer.category}:${index}`,
      hash: transfer.hash,
      from: transfer.from.toLowerCase(),
      to: transfer.to?.toLowerCase() ?? null,
      value: value === undefined || decimals === undefined ? null : Number(value) / 10 ** decimals,
      erc721TokenId: null,
      erc1155Metadata:
        transfer.entries?.map(([tokenId, amount]) => ({ tokenId: quantityHex(tokenId), value: quantityHex(amount) })) ??
        null,
      tokenId: transfer.tokenId === undefined ? null : quantityHex(transfer.tokenId),
      asset: transfer.asset === undefined ? (native ? "ETH" : null) : transfer.asset,
      category: transfer.category,
      rawContract: {
        value: value === undefined ? null : quantityHex(value),
        address: native ? null : (transfer.contract?.toLowerCase() ?? null),
        decimal: decimals === undefined ? null : quantityHex(BigInt(decimals)),
      },
      ...(withMetadata && transfer.time !== undefined ? { metadata: { blockTimestamp: transfer.time } } : {}),
    }
  }
}
