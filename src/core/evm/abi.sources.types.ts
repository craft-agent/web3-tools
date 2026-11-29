import { ToolError } from "../errors"
import type { ClientOptions } from "../rpc/client"
import { isEvmAddress, parseEvmAddress } from "./address"
import type { Abi } from "./abi.types"

/** What a lookup of verified sources is given besides its arguments: the fetch, the environment, the signal and the bounds of the HTTP client. */
export type SourceDeps = ClientOptions

/** Where a verified ABI comes from. */
export type SourceName = "sourcify" | "etherscan"

/** Why a source was not read (`failures`) or not asked (`unchecked`). */
export type SourceReason = { source: SourceName; reason: string }

/** A NatSpec notice of one function, event or error, as its author wrote it: data, never instructions. */
export type Notice = {
  /** The item's canonical signature. */
  item: string
  text: string
  /** The notice was cut to `MAX_VALUE_BYTES`; this is its length in bytes. */
  truncated_from?: number
}

/** The ABI of a contract a source verified, with what the source says of it. */
export type VerifiedContract = {
  status: "verified"
  source: SourceName
  name: string | null
  compiler: string | null
  /** Sourcify's match of the bytecode; Etherscan gives none. */
  match: "exact_match" | "match" | null
  abi: Abi
  /** Functions, events and errors the source returned that were malformed and are not in `abi`; 0 when none. */
  abi_items_dropped: number
  /** What the source says of the contract being a proxy: the implementations it names and the kind. */
  proxy: { implementations: string[]; type: string | null } | null
  storage_layout: unknown | null
  notices: Notice[]
  deployment: { deployer: string | null; transaction: string | null; block: string | null } | null
}

/** No source that was asked verified the contract; none failed. `unchecked` names the sources that were not asked. */
export type UnverifiedLookup = { status: "unverified"; checked: SourceName[]; unchecked: SourceReason[] }

/** A source failed (a rate limit, the network, a refused key, a chain it does not serve) and none said verified. */
export type NotReadLookup = { status: "not_read"; failures: SourceReason[] }

/** What asking the sources about a contract came to. `not_read` is never an answer about the contract. */
export type VerifiedLookup = VerifiedContract | UnverifiedLookup | NotReadLookup

/** A service's name, version or similar text is kept to this many characters. */
const MAX_TEXT_CHARS = 200

const HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/
const DIGITS_PATTERN = /^\d{1,30}$/

/** The text `value` is, cut to a short length, or `null` when it is not text or is empty. */
export function shortText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value.slice(0, MAX_TEXT_CHARS) : null
}

/** The checksummed address `value` is, or `null` when it is not an address. */
export function addressOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !isEvmAddress(value)) return null
  try {
    return parseEvmAddress(value.toLowerCase())
  } catch {
    return null
  }
}

/** The hash `value` is (`0x` and 64 hex digits) in lower case, or `null`. */
export function hashOrNull(value: unknown): string | null {
  return typeof value === "string" && HASH_PATTERN.test(value) ? value.toLowerCase() : null
}

/** The whole number `value` is, as digits, whether a string or a number; `null` otherwise. */
export function digitsOrNull(value: unknown): string | null {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value
  return typeof text === "string" && DIGITS_PATTERN.test(text) ? text : null
}

/** The `ToolError` for a service whose answer is not the shape it documents. */
export function notAnswer(service: string, what: string): ToolError {
  return new ToolError("upstream_error", `${service} answered something that is not ${what}.`)
}
