import { bytesToHex } from "@noble/curves/utils.js"
import { bytesOfHex } from "./abi"
import { decodeParams } from "./abi.codec"
import { cutHex } from "./abi.json"
import { canonicalSignature, itemSelector, parseSignature, SELECTOR_BYTES } from "./abi.signature"
import type { Abi, DecodedValue } from "./abi.types"

/** Why a call reverted, as far as its data tells. */
export type DecodedRevert =
  | { kind: "empty" }
  | { kind: "error"; message: string; invalid_utf8?: true; truncated_from?: number }
  | { kind: "panic"; code: string; meaning: string | null }
  | { kind: "custom"; name: string; signature: string; selector: string; args: DecodedValue[] }
  | { kind: "unknown"; selector: string | null; data: string; truncated_from?: number }

const ERROR_ITEM = parseSignature("error Error(string)")
const PANIC_ITEM = parseSignature("error Panic(uint256)")
/** The selector of `Error(string)`, which Solidity's `require` and `revert` with a message revert with. */
export const ERROR_SELECTOR = itemSelector(ERROR_ITEM)

/** The selector of `Panic(uint256)`, which a failed `assert` or a checked operation reverts with. */
export const PANIC_SELECTOR = itemSelector(PANIC_ITEM)

/** What Solidity means by each `Panic(uint256)` code (https://docs.soliditylang.org/en/latest/control-structures.html). */
export const PANIC_MEANINGS: ReadonlyMap<bigint, string> = new Map([
  [0x00n, "a compiler-inserted panic"],
  [0x01n, "an assert failed"],
  [0x11n, "an arithmetic operation overflowed or underflowed outside an unchecked block"],
  [0x12n, "a division or modulo by zero"],
  [0x21n, "a value was converted to an enum with no such member"],
  [0x22n, "a storage byte array is incorrectly encoded"],
  [0x31n, "pop() was called on an empty array"],
  [0x32n, "an array, bytesN or slice was accessed out of bounds"],
  [0x41n, "too much memory was allocated, or an array is too large"],
  [0x51n, "a zero-initialized variable of internal function type was called"],
])

function errorOf(rest: Uint8Array): DecodedRevert | undefined {
  const [message] = decodeParams(ERROR_ITEM.inputs, rest) ?? []
  if (typeof message?.value !== "string") return undefined
  return {
    kind: "error",
    message: message.value,
    ...(message.invalid_utf8 === true ? { invalid_utf8: true as const } : {}),
    ...(message.truncated_from === undefined ? {} : { truncated_from: message.truncated_from }),
  }
}

function panicOf(rest: Uint8Array): DecodedRevert | undefined {
  const [code] = decodeParams(PANIC_ITEM.inputs, rest) ?? []
  if (typeof code?.value !== "string") return undefined
  return {
    kind: "panic",
    code: `0x${BigInt(code.value).toString(16)}`,
    meaning: PANIC_MEANINGS.get(BigInt(code.value)) ?? null,
  }
}

/**
 * What the revert data `data` says: nothing (`empty`), `Error(string)`, `Panic(uint256)` with the Solidity meaning of
 * its code, a custom error of `abi`, or an `unknown` one with its selector and its data (cut at `MAX_VALUE_BYTES`).
 * `undefined` when the data is not hex, or a revert it names does not decode as it says.
 */
export function decodeRevert(data: string, abi: Abi = []): DecodedRevert | undefined {
  const bytes = bytesOfHex(data)
  if (!bytes) return undefined
  if (bytes.length === 0) return { kind: "empty" }
  const { hex, cutFrom } = cutHex(bytes)
  const unknown = (selector: string | null): DecodedRevert => ({
    kind: "unknown",
    selector,
    data: hex,
    ...(cutFrom === undefined ? {} : { truncated_from: cutFrom }),
  })
  if (bytes.length < SELECTOR_BYTES) return unknown(null)
  const selector = `0x${bytesToHex(bytes.subarray(0, SELECTOR_BYTES))}`
  const rest = bytes.subarray(SELECTOR_BYTES)
  if (selector === ERROR_SELECTOR) return errorOf(rest)
  if (selector === PANIC_SELECTOR) return panicOf(rest)
  const item = abi.find((candidate) => candidate.type === "error" && itemSelector(candidate) === selector)
  if (!item) return unknown(selector)
  const args = decodeParams(item.inputs, rest)
  return args && { kind: "custom", name: item.name, signature: canonicalSignature(item), selector, args }
}
