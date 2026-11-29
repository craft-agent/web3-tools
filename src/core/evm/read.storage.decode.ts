import { bytesToHex, hexToBytes } from "@noble/curves/utils.js"
import { keccak_256 } from "@noble/hashes/sha3.js"
import type { JsonValue } from "../errors"
import { decodeUtf8, word, WORD_BYTES } from "./abi"
import { MAX_VALUE_BYTES } from "./abi.json"
import { parseEvmAddress } from "./address"
import type { LayoutVariable } from "./read.storage.layout"
import { MAX_UINT256 } from "./uint256"

/** The most slots of a long string or bytes value that are read. */
const MAX_DATA_SLOTS = MAX_VALUE_BYTES / WORD_BYTES

/** What a mapping, an array's elements or a struct's members are left as: their places are derived from keys and indexes. */
export const NOT_DERIVED = "elements are not derived"

const BITS_PER_BYTE = 8
const ADDRESS_DIGITS = 40
const MAX_PARTIAL_UTF8 = 3

/** What a variable's word holds, decoded by its type; `value` is `null` where the type is not decoded, and `note` says why. */
export type VariableValue = {
  value: JsonValue | null
  note: string | null
  /** A long string or bytes value was cut to 1024 bytes: its length in bytes. */
  truncated_from?: number
  /** A string whose bytes are not UTF-8: `value` is its bytes as `0x` hex. */
  invalid_utf8?: true
}

/** Reads the word at a storage slot of the contract, at the one block, as `0x` and 64 hex digits. */
export type SlotReader = (slot: bigint) => Promise<string>

const INTEGER = /^(u?)int\d+$/
const FIXED_BYTES = /^bytes\d+$/

function plain(value: JsonValue | null, note: string | null = null): VariableValue {
  return { value, note }
}

/** The `bytes` of `value` that start `offset` bytes from the low end of the word. */
function slice(value: bigint, offset: number, bytes: number): bigint {
  return (value >> BigInt(offset * BITS_PER_BYTE)) & ((1n << BigInt(bytes * BITS_PER_BYTE)) - 1n)
}

function inplace(variable: LayoutVariable, value: bigint): VariableValue {
  const { type, offset, bytes } = variable
  if (type.startsWith("struct ") || type.endsWith("]") || bytes > WORD_BYTES) return plain(null, NOT_DERIVED)
  if (bytes < 1 || offset + bytes > WORD_BYTES)
    return plain(null, "the layout's place for the value is not inside one slot")
  const held = slice(value, offset, bytes)
  const integer = INTEGER.exec(type)
  if (type === "address" || type === "address payable" || type.startsWith("contract ")) {
    return plain(parseEvmAddress(`0x${held.toString(16).padStart(ADDRESS_DIGITS, "0")}`))
  }
  if (type === "bool") return plain(held !== 0n)
  if (type.startsWith("enum ")) return plain(held.toString())
  if (integer) {
    const bits = BigInt(bytes * BITS_PER_BYTE)
    return plain((integer[1] === "" && held >= 1n << (bits - 1n) ? held - (1n << bits) : held).toString())
  }
  if (FIXED_BYTES.test(type)) return plain(`0x${held.toString(16).padStart(bytes * 2, "0")}`)
  return plain(null, `the type ${type} is not decoded; the raw word holds the value`)
}

/** The text of `bytes`, which was cut when `cut`: a cut can fall inside a character, so up to 3 bytes are dropped to end on one. */
function textOf(bytes: Uint8Array, cut: boolean): { text: string; bytes: Uint8Array } | undefined {
  for (let drop = 0; drop <= (cut ? MAX_PARTIAL_UTF8 : 0) && drop <= bytes.length; drop++) {
    const head = bytes.subarray(0, bytes.length - drop)
    const text = decodeUtf8(head)
    if (text !== undefined) return { text, bytes: head }
  }
  return undefined
}

function bytesValue(variable: LayoutVariable, data: Uint8Array, length: number): VariableValue {
  const cut = length > data.length
  const cutFrom = cut ? { truncated_from: length } : {}
  if (variable.type === "string") {
    const text = textOf(data, cut)
    if (text) return { value: text.text, note: null, ...cutFrom }
    return { value: `0x${bytesToHex(data)}`, note: null, invalid_utf8: true, ...cutFrom }
  }
  return { value: `0x${bytesToHex(data)}`, note: null, ...cutFrom }
}

/** The data of a long string or bytes value of `length` bytes kept from `slot` at keccak256(slot): its first 1024 bytes. */
async function longData(slot: bigint, length: number, read: SlotReader): Promise<Uint8Array> {
  const kept = Math.min(length, MAX_VALUE_BYTES)
  const base = BigInt(`0x${bytesToHex(keccak_256(hexToBytes(word(slot))))}`)
  const slots = Math.min(Math.ceil(kept / WORD_BYTES), MAX_DATA_SLOTS)
  const words = await Promise.all(
    Array.from({ length: slots }, (_, index) => read((base + BigInt(index)) & MAX_UINT256)),
  )
  return hexToBytes(words.map((held) => held.slice(2)).join("")).subarray(0, kept)
}

/**
 * A `string` or `bytes` variable. A value of up to 31 bytes sits in its slot with its length (twice) in the last
 * byte; a longer one has twice its length plus one in the slot and its data at keccak256(slot), a word per 32 bytes,
 * of which at most 32 words (1024 bytes) are read.
 */
async function bytesOf(variable: LayoutVariable, value: bigint, read: SlotReader): Promise<VariableValue> {
  if ((value & 1n) === 0n) {
    const length = Number(value & 0xffn) / 2
    if (length > WORD_BYTES - 1) return plain(null, "the slot does not hold a valid short string or bytes value")
    return bytesValue(variable, hexToBytes(word(value)).subarray(0, length), length)
  }
  const length = value >> 1n
  if (length > BigInt(Number.MAX_SAFE_INTEGER)) return plain(null, "the slot does not hold a credible length")
  return bytesValue(variable, await longData(variable.slot, Number(length), read), Number(length))
}

/**
 * The value of `variable` in `value`, the word at its slot: an address, a flag, an integer (signed or not, from its
 * packed place), a `bytesN`, an enum (as its integer) or a contract (as an address); a `string` or `bytes`, short or
 * long (`read` fetches the data slots); a dynamic array as its length. A mapping, an array's elements and a struct are
 * not derived: they come back `null` with a note. A type that is not known is returned as `null` with a note.
 */
export async function decodeVariable(
  variable: LayoutVariable,
  value: bigint,
  read: SlotReader,
): Promise<VariableValue> {
  if (variable.encoding === "mapping") return plain(null, NOT_DERIVED)
  if (variable.encoding === "dynamic_array") return plain(value.toString(), NOT_DERIVED)
  if (variable.encoding === "bytes") return bytesOf(variable, value, read)
  return inplace(variable, value)
}
