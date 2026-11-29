import { isPlainObject } from "../rpc/mask"
import type { FakeRpcAnswer } from "../rpc/testing"
import { inContext, invalidParams, NODE_ERROR_CODES } from "./testing.cluster.answers"
import { accountValue, type FakeAccounts, type TokenEntry } from "./testing.cluster.state"

/** The encodings the fake serves an account in. */
export const ENCODINGS = ["jsonParsed", "base64"] as const

type Encoding = (typeof ENCODINGS)[number]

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
  if (encoding === undefined) return invalidParams("The fake serves jsonParsed and base64 only.")
  if (!Array.isArray(addresses)) return invalidParams("The fake takes a list of addresses.")
  if (addresses.length > MAX_MULTIPLE_ACCOUNTS) {
    return invalidParams(`Too many inputs provided; max ${MAX_MULTIPLE_ACCOUNTS}`)
  }
  return inContext(
    slot,
    addresses.map((address) => accountValue(accounts, String(address), encoding)),
  )
}

/** What `getTokenAccountsByOwner` answers for `[owner, filter, config]` at `slot`: the owner's token accounts of the filter's `programId` or `mint`. */
export function tokenAccountsByOwner(
  accounts: FakeAccounts,
  slot: bigint,
  [owner, filter, config]: unknown[],
): FakeRpcAnswer {
  const encoding = encodingOf(config)
  if (encoding === undefined) return invalidParams("The fake serves jsonParsed and base64 only.")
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
