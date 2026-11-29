import { base58 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { SOLANA_ADDRESS_BYTES } from "./address"
import type { DecodedMessage } from "./message.decode"
import type { SolanaAccount } from "./reads"

/**
 * What an Address Lookup Table account holds: a 56-byte header (`LookupTableMeta`: a u32 account type, which is 1 for a
 * table; the u64 deactivation slot, which is `u64::MAX` while active; the u64 slot it was last extended in; the u8
 * index that extension started from; the authority as a 1-byte tag and 32 bytes; 2 bytes of padding) and then 32-byte
 * addresses to its end. As `solana-sdk` lays it out (anza-xyz/solana-sdk @ 7b382f6, `address-lookup-table-interface/src/state.rs`:
 * `LOOKUP_TABLE_META_SIZE` 56, `ProgramState::LookupTable` as variant 1).
 */
const TABLE_META_BYTES = 56
const TABLE_TYPE = 1
const DEACTIVATION_SLOT_OFFSET = 4
export const NOT_DEACTIVATED = 2n ** 64n - 1n

/** What the read of one lookup table said. */
export type TableOutcome =
  | { status: "read"; addresses: string[]; deactivated: boolean }
  | { status: "missing" }
  | { status: "wrong_owner"; owner: string }
  | { status: "invalid"; reason: string }
  | { status: "not_read"; reason: string }

/** An account a message names, once its lookups are resolved: `address` is `null` for one that could not be. */
export type ResolvedKey = {
  address: string | null
  signer: boolean | null
  writable: boolean | null
  /** Set for an account loaded from a lookup table: the table and the index in it. */
  lookup?: { table: string; index: number }
}

/** The accounts of a message in the order its instructions index them, and what could not be resolved. */
export type ResolvedKeys = { keys: ResolvedKey[]; resolved: number; unresolved: number; notRead: string[] }

/** The table an account `account` (as read; `null` when there is none) holds, or what is wrong with it. */
export function tableOutcome(account: SolanaAccount | null): TableOutcome {
  if (account === null) return { status: "missing" }
  if (account.owner !== SOLANA_PROGRAMS.addressLookupTableProgram)
    return { status: "wrong_owner", owner: account.owner }
  const data = account.data
  if (data === undefined || data.length < TABLE_META_BYTES) {
    return { status: "invalid", reason: "it is shorter than a table's 56-byte header" }
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (view.getUint32(0, true) !== TABLE_TYPE) return { status: "invalid", reason: "it is not an initialized table" }
  const body = data.length - TABLE_META_BYTES
  if (body % SOLANA_ADDRESS_BYTES !== 0)
    return { status: "invalid", reason: "its addresses are not whole 32-byte keys" }
  const addresses = Array.from({ length: body / SOLANA_ADDRESS_BYTES }, (_, index) => {
    const start = TABLE_META_BYTES + index * SOLANA_ADDRESS_BYTES
    return base58.encode(data.subarray(start, start + SOLANA_ADDRESS_BYTES))
  })
  return {
    status: "read",
    addresses,
    deactivated: view.getBigUint64(DEACTIVATION_SLOT_OFFSET, true) !== NOT_DEACTIVATED,
  }
}

function whyNot(table: string, outcome: TableOutcome | undefined): string | undefined {
  if (outcome === undefined) return `The address lookup table ${table} was not read.`
  if (outcome.status === "missing") return `The address lookup table ${table} does not exist.`
  if (outcome.status === "wrong_owner") {
    return `The account ${table} is owned by ${outcome.owner}, not by the Address Lookup Table program, so it is not read as a table.`
  }
  if (outcome.status === "invalid")
    return `The account ${table} is not a readable address lookup table: ${outcome.reason}.`
  if (outcome.status === "not_read") return `The address lookup table ${table} was not read: ${outcome.reason}`
  return undefined
}

/** The static account `index` of a message: its address and, from the header, whether it signs and is writable. */
export function staticKey(message: Pick<DecodedMessage, "header" | "staticKeys">, index: number): ResolvedKey {
  const { requiredSignatures, readonlySigned, readonlyUnsigned } = message.header
  const signer = index < requiredSignatures
  const writable = signer
    ? index < requiredSignatures - readonlySigned
    : index < message.staticKeys.length - readonlyUnsigned
  return { address: message.staticKeys[index], signer, writable }
}

/**
 * Every account of `message` in the order its instructions index them: the static keys, then the accounts loaded
 * writable from each table in turn, then those loaded read only. A loaded account is never a signer. Where a table
 * is not `read` (`tables` has no entry for it, it is missing, owned by another program, not a table, or the read
 * failed), or an index is past its last address, the account is `{ address: null, lookup: { table, index } }`, and
 * `notRead` names the table or the indexes.
 */
export function resolveKeys(message: DecodedMessage, tables: ReadonlyMap<string, TableOutcome>): ResolvedKeys {
  const keys = message.staticKeys.map((_, index) => staticKey(message, index))
  const loads = [true, false].flatMap((writable) =>
    message.lookups.flatMap(({ table, writableIndexes, readonlyIndexes }) =>
      (writable ? writableIndexes : readonlyIndexes).map((index) => ({ table, index, writable })),
    ),
  )
  const reasons = new Map<string, string>()
  const outOfRange = new Map<string, number[]>()
  let resolved = 0
  for (const { table, index, writable } of loads) {
    const outcome = tables.get(table)
    const reason = whyNot(table, outcome)
    if (reason !== undefined) reasons.set(table, reason)
    const address = outcome?.status === "read" ? (outcome.addresses[index] ?? null) : null
    if (outcome?.status === "read" && address === null) {
      outOfRange.set(table, [...(outOfRange.get(table) ?? []), index])
    }
    if (address !== null) resolved++
    keys.push({ address, signer: false, writable, lookup: { table, index } })
  }
  for (const [table, indexes] of outOfRange) {
    const outcome = tables.get(table)
    const size = outcome?.status === "read" ? outcome.addresses.length : 0
    const which = indexes.length === 1 ? `index ${indexes[0]} is` : `indexes ${indexes.join(", ")} are`
    reasons.set(table, `The address lookup table ${table} holds ${size} addresses: ${which} out of range.`)
  }
  return { keys, resolved, unresolved: loads.length - resolved, notRead: [...reasons.values()] }
}
