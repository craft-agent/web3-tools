import { isPlainObject } from "../rpc/mask"
import { WORD_BYTES } from "./abi"
import type { VerifiedContract, VerifiedLookup } from "./abi.sources.types"
import { unaskedWords } from "./abi.sources.words"
import type { AbiOrigin, ResolvedAbi } from "./proxy"
import { MAX_UINT256 } from "./uint256"

/** How a variable is stored, as the compiler's layout says: in its slot, as a string or bytes, or as a mapping or array. */
export type StorageEncoding = "inplace" | "mapping" | "dynamic_array" | "bytes"

/** One state variable of a storage layout: where it sits and what it is. */
export type LayoutVariable = {
  name: string
  /** The type as the compiler names it: `uint256`, `mapping(address => uint256)`, `contract IERC20`. */
  type: string
  slot: bigint
  /** The byte the value starts at inside the slot, counted from its low end. */
  offset: number
  encoding: string
  /** The bytes the value takes inside its slot, or in all for a value spanning slots. */
  bytes: number
}

/** The storage layout of a verified contract, as far as this tool reads it. */
export type StorageLayout = { variables: LayoutVariable[] }

/** A contract's storage layout and whose it is, or why there is none. */
export type LayoutOutcome = { layout: StorageLayout; origin: AbiOrigin } | { layout: null; why: string }

const DIGITS = /^\d+$/

function digitsOf(value: unknown): bigint | undefined {
  return typeof value === "string" && DIGITS.test(value) ? BigInt(value) : undefined
}

function variableOf(entry: unknown, types: Record<string, unknown>): LayoutVariable | undefined {
  if (!isPlainObject(entry) || typeof entry.label !== "string" || typeof entry.type !== "string") return undefined
  const slot = digitsOf(entry.slot)
  const type = Object.hasOwn(types, entry.type) ? types[entry.type] : undefined
  if (
    slot === undefined ||
    slot > MAX_UINT256 ||
    !isPlainObject(type) ||
    typeof type.label !== "string" ||
    typeof type.encoding !== "string"
  ) {
    return undefined
  }
  const bytes = digitsOf(type.numberOfBytes)
  const { offset } = entry
  if (
    bytes === undefined ||
    typeof offset !== "number" ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset >= WORD_BYTES
  ) {
    return undefined
  }
  return { name: entry.label, type: type.label, slot, offset, encoding: type.encoding, bytes: Number(bytes) }
}

/**
 * The variables of a compiler's storage layout (`{ storage, types }`), or `undefined` when it is anything else. One
 * entry that does not read makes the whole layout unread: a list with a variable missing would answer "no such
 * variable" for one that exists.
 */
function parseLayout(raw: unknown): StorageLayout | undefined {
  if (!isPlainObject(raw) || !Array.isArray(raw.storage)) return undefined
  const types = isPlainObject(raw.types) ? raw.types : {}
  const variables = (raw.storage as unknown[]).map((entry) => variableOf(entry, types))
  return variables.every((variable) => variable !== undefined)
    ? { variables: variables as LayoutVariable[] }
    : undefined
}

function unreadBecause(lookup: Exclude<VerifiedLookup, VerifiedContract>, subject: string): string {
  if (lookup.status === "unverified") {
    return `the ${subject} is not verified${unaskedWords(lookup)}, so it has no storage layout`
  }
  const failures = lookup.failures.map(({ source, reason }) => `${source}: ${reason}`).join("; ")
  return `the verified sources could not be read for the ${subject} (${failures}), so its storage layout is not known`
}

/**
 * The storage layout variables are read by name from: the implementation's for a proxy (its code runs on the proxy's
 * storage), else the contract's own. No layout comes with why: the source is not verified or could not be read, it
 * published none (Sourcify gives one for what it compiled; Etherscan gives none), the proxy's implementation is not
 * known, or the layout is not in the shape solc writes.
 */
export function storageLayoutOf(resolved: ResolvedAbi): LayoutOutcome {
  const behindProxy = resolved.implementation !== null
  if (!behindProxy && resolved.proxy.proxy !== null && resolved.implementation_address === null) {
    return {
      layout: null,
      why: "the proxy's implementation is not known at this block, so its storage layout is not known",
    }
  }
  const origin: AbiOrigin = behindProxy ? "implementation" : "contract"
  const lookup = resolved.implementation ?? resolved.contract
  if (lookup.status !== "verified") return { layout: null, why: unreadBecause(lookup, origin) }
  if (lookup.storage_layout === null) {
    return { layout: null, why: `the verified source of the ${origin} published no storage layout` }
  }
  const layout = parseLayout(lookup.storage_layout)
  if (layout === undefined) {
    return { layout: null, why: `the storage layout of the ${origin} is not in the shape the compiler writes` }
  }
  return { layout, origin }
}
