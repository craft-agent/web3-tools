import { canonicalSignature } from "./abi.signature"
import type { NamedFunction } from "./contract.powers"
import type { MergedAbiItem } from "./proxy"
import type { ContractResult } from "./read.contract.schema"

const MAX_FUNCTIONS = 80
const MAX_EVENTS = 80
const MAX_ERRORS = 40
const MAX_NOTICES = 40

/** What the ABI says of a contract, as the result lists it. */
export type AbiListing = Pick<
  ContractResult,
  "functions" | "events" | "events_omitted" | "errors" | "errors_omitted" | "notices" | "notices_omitted"
> & {
  /** Every function that can change state, or whose mutability is not given; the names powers are read from. */
  writes: NamedFunction[]
}

function capped<T>(items: readonly T[], max: number): { listed: T[]; omitted: number } {
  return { listed: items.slice(0, max), omitted: Math.max(items.length - max, 0) }
}

function isRead(merged: MergedAbiItem): boolean {
  return merged.item.stateMutability === "view" || merged.item.stateMutability === "pure"
}

function functionEntry({ item, origin }: MergedAbiItem): ContractResult["functions"]["read"][number] {
  return { signature: canonicalSignature(item), mutability: item.stateMutability ?? null, origin }
}

function itemEntry({ item, origin }: MergedAbiItem): { signature: string; origin: MergedAbiItem["origin"] } {
  return { signature: canonicalSignature(item), origin }
}

/**
 * The functions (split into reads and writes), events, errors and NatSpec notices of `abi`, in the ABI's order (the
 * implementation's items first), each list cut at its cap with what it left out counted. A function whose ABI gives no
 * mutability is a write: the stricter reading, as for a write class.
 */
export function listAbi(abi: readonly MergedAbiItem[]): AbiListing {
  const functions = abi.filter(({ item }) => item.type === "function")
  const reads = capped(functions.filter(isRead).map(functionEntry), MAX_FUNCTIONS)
  const writes = capped(functions.filter((merged) => !isRead(merged)).map(functionEntry), MAX_FUNCTIONS)
  const events = capped(abi.filter(({ item }) => item.type === "event").map(itemEntry), MAX_EVENTS)
  const errors = capped(abi.filter(({ item }) => item.type === "error").map(itemEntry), MAX_ERRORS)
  const notices = capped(
    abi.flatMap(({ item, origin, notice }) =>
      notice === null ? [] : [{ item: canonicalSignature(item), origin, ...notice }],
    ),
    MAX_NOTICES,
  )
  return {
    functions: {
      read: reads.listed,
      read_omitted: reads.omitted,
      write: writes.listed,
      write_omitted: writes.omitted,
    },
    events: events.listed,
    events_omitted: events.omitted,
    errors: errors.listed,
    errors_omitted: errors.omitted,
    notices: notices.listed,
    notices_omitted: notices.omitted,
    writes: functions
      .filter((merged) => !isRead(merged))
      .map(({ item }) => ({ name: item.name, signature: canonicalSignature(item) })),
  }
}
