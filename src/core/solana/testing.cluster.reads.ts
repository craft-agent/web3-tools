import { formatAmount } from "../amount"
import { isPlainObject } from "../rpc/mask"
import type { FakeRpcAnswer } from "../rpc/testing"
import { inContext, invalidParams, NODE_ERROR_CODES } from "./testing.cluster.answers"
import { accountValue, type FakeAccounts, type TokenEntry } from "./testing.cluster.state"

/** The encodings the fake serves an account in. */
export const ENCODINGS = ["jsonParsed", "base64"] as const

type Encoding = (typeof ENCODINGS)[number]

const ENCODING_REFUSAL = "The fake serves jsonParsed and base64 only."

/** The most addresses a node takes in one `getMultipleAccounts`. */
const MAX_MULTIPLE_ACCOUNTS = 100

function encodingOf(config: unknown): Encoding | undefined {
  const encoding = isPlainObject(config) ? config.encoding : undefined
  return ENCODINGS.find((known) => known === encoding)
}

/**
 * The refusal of a request that asks for a slot the cluster has not reached (`minContextSlot` in any of its params),
 * as a node answers it; `undefined` when the request names none or the cluster is at it.
 */
export function minContextRefusal(params: readonly unknown[], slot: bigint): FakeRpcAnswer | undefined {
  const config = params.find((param) => isPlainObject(param) && typeof param.minContextSlot === "number")
  if (!isPlainObject(config) || BigInt(config.minContextSlot as number) <= slot) return undefined
  return { error: { code: NODE_ERROR_CODES.minContextSlot, message: "Minimum context slot has not been reached" } }
}

/** What `getMultipleAccounts` answers for `[addresses, config]` at `slot`: each account or `null`, in order. */
export function multipleAccounts(accounts: FakeAccounts, slot: bigint, [addresses, config]: unknown[]): FakeRpcAnswer {
  const encoding = encodingOf(config)
  if (encoding === undefined) return invalidParams(ENCODING_REFUSAL)
  if (!Array.isArray(addresses)) return invalidParams("The fake takes a list of addresses.")
  if (addresses.length > MAX_MULTIPLE_ACCOUNTS) {
    return invalidParams(`Too many inputs provided; max ${MAX_MULTIPLE_ACCOUNTS}`)
  }
  return inContext(
    slot,
    addresses.map((address) => accountValue(accounts, String(address), encoding)),
  )
}

/** The slots in an epoch on mainnet. */
const SLOTS_IN_EPOCH = 432_000n

/** What `getEpochInfo` answers: the epoch the cluster is in, at the start of it, with no context, as a node's answer has none. */
export function epochInfo(slot: bigint, blockHeight: bigint, epoch: bigint): FakeRpcAnswer {
  return {
    result: {
      absoluteSlot: Number(slot),
      blockHeight: Number(blockHeight),
      epoch: Number(epoch),
      slotIndex: 0,
      slotsInEpoch: Number(SLOTS_IN_EPOCH),
      transactionCount: 0,
    },
  }
}

/** The most token accounts a node lists in `getTokenLargestAccounts`. */
const MAX_LARGEST_ACCOUNTS = 20

/** What `getTokenLargestAccounts` answers for `[mint, config]` at `slot`: the mint's token accounts that hold something, the largest first, at most 20. */
export function largestAccounts(accounts: FakeAccounts, slot: bigint, [mint]: unknown[]): FakeRpcAnswer {
  const mintEntry = accounts.get(String(mint))
  if (mintEntry?.kind !== "mint") return invalidParams("Invalid param: could not find mint")
  const held = [...accounts].flatMap(([address, entry]) =>
    entry.kind === "token" && entry.mint === mint && entry.amount > 0n ? [{ address, amount: entry.amount }] : [],
  )
  held.sort((a, b) => (a.amount === b.amount ? 0 : a.amount < b.amount ? 1 : -1))
  return inContext(
    slot,
    held.slice(0, MAX_LARGEST_ACCOUNTS).map(({ address, amount }) => ({
      address,
      amount: amount.toString(),
      decimals: mintEntry.decimals,
      uiAmount: Number(amount) / 10 ** mintEntry.decimals,
      uiAmountString: formatAmount(amount, mintEntry.decimals),
    })),
  )
}

/** What `getTokenAccountsByOwner` answers for `[owner, filter, config]` at `slot`: the owner's token accounts of the filter's `programId` or `mint`. */
export function tokenAccountsByOwner(
  accounts: FakeAccounts,
  slot: bigint,
  [owner, filter, config]: unknown[],
): FakeRpcAnswer {
  const encoding = encodingOf(config)
  if (encoding === undefined) return invalidParams(ENCODING_REFUSAL)
  if (!isPlainObject(filter) || (filter.programId === undefined) === (filter.mint === undefined)) {
    return invalidParams("The fake takes a filter of one programId or one mint.")
  }
  const ofFilter = (entry: TokenEntry) =>
    filter.programId === undefined ? entry.mint === filter.mint : entry.owner === filter.programId
  const held = [...accounts].flatMap(([pubkey, entry]) =>
    entry.kind === "token" && entry.holder === owner && ofFilter(entry)
      ? [{ pubkey, account: accountValue(accounts, pubkey, encoding) }]
      : [],
  )
  return inContext(slot, held)
}
