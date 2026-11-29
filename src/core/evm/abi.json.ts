import { bytesToHex } from "@noble/curves/utils.js"
import { ToolError, type JsonValue } from "../errors"
import { decodeUtf8 } from "./abi"
import { parseEvmAddress } from "./address"
import { canonicalType, splitArray } from "./abi.signature"
import type { AbiParam, CutPart, DecodedValue, InvalidPart } from "./abi.types"

/** A decoded `string` or `bytes` longer than this many bytes is cut to it, and says how long it was. */
export const MAX_VALUE_BYTES = 1024

const UTF8_CONTINUATION_MASK = 0b1100_0000
const UTF8_CONTINUATION = 0b1000_0000

const INT_PATTERN = /^u?int\d+$/
const FIXED_BYTES_PATTERN = /^bytes\d+$/

/** A decoded value that is not what its type says: the data is not a value of the type. */
class Unreadable extends Error {}

/** `text` cut to `MAX_VALUE_BYTES` bytes at a whole character; `cutFrom` is the length in bytes when it was cut. */
export function cutText(text: string): { text: string; cutFrom?: number } {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= MAX_VALUE_BYTES) return { text }
  let end = MAX_VALUE_BYTES
  while (end > 0 && ((bytes[end] as number) & UTF8_CONTINUATION_MASK) === UTF8_CONTINUATION) end--
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), cutFrom: bytes.length }
}

/** `bytes` as `0x` hex, cut to `MAX_VALUE_BYTES` bytes; `cutFrom` is the length in bytes when it was cut. */
export function cutHex(bytes: Uint8Array): { hex: string; cutFrom?: number } {
  if (bytes.length <= MAX_VALUE_BYTES) return { hex: `0x${bytesToHex(bytes)}` }
  return { hex: `0x${bytesToHex(bytes.subarray(0, MAX_VALUE_BYTES))}`, cutFrom: bytes.length }
}

function objectKeyed(names: readonly (string | undefined)[]): names is string[] {
  return names.every((name) => name !== undefined && name !== "") && new Set(names).size === names.length
}

function checksummed(raw: unknown): string {
  if (typeof raw !== "string") throw new Unreadable()
  try {
    return parseEvmAddress(raw.toLowerCase())
  } catch (error) {
    if (error instanceof ToolError) throw new Unreadable()
    throw error
  }
}

/** What a value turned out to need saying: parts cut at `MAX_VALUE_BYTES`, and strings that are not UTF-8. */
type Marks = { cuts: CutPart[]; invalid: InvalidPart[] }

function tupleJson(param: AbiParam, raw: unknown, path: string, marks: Marks): JsonValue {
  const components = param.components ?? []
  if (!Array.isArray(raw) || raw.length !== components.length) throw new Unreadable()
  const names = components.map((component) => component.name)
  if (objectKeyed(names)) {
    return Object.fromEntries(
      components.map((component, index) => [
        names[index],
        jsonOf(component, raw[index], `${path}.${names[index]}`, marks),
      ]),
    )
  }
  return components.map((component, index) => jsonOf(component, raw[index], `${path}[${index}]`, marks))
}

function jsonOf(param: AbiParam, raw: unknown, path: string, marks: Marks): JsonValue {
  const array = splitArray(param.type)
  if (array) {
    if (!Array.isArray(raw)) throw new Unreadable()
    const element = { ...param, type: array.element }
    return raw.map((item: unknown, index) => jsonOf(element, item, `${path}[${index}]`, marks))
  }
  const { type } = param
  if (type === "tuple") return tupleJson(param, raw, path, marks)
  if (type === "address") return checksummed(raw)
  if (type === "bool") {
    if (typeof raw !== "boolean") throw new Unreadable()
    return raw
  }
  if (type === "string" || type === "bytes" || type === "function" || FIXED_BYTES_PATTERN.test(type)) {
    if (!(raw instanceof Uint8Array)) throw new Unreadable()
    if (type === "string") {
      const text = decodeUtf8(raw)
      if (text !== undefined) {
        const { text: shown, cutFrom } = cutText(text)
        if (cutFrom !== undefined) marks.cuts.push({ path, truncated_from: cutFrom })
        return shown
      }
      marks.invalid.push({ path })
    }
    const { hex, cutFrom } = cutHex(raw)
    if (cutFrom !== undefined) marks.cuts.push({ path, truncated_from: cutFrom })
    return hex
  }
  if (INT_PATTERN.test(type)) {
    if (typeof raw !== "bigint") throw new Unreadable()
    return raw.toString()
  }
  throw new Unreadable()
}

function describedParam(param: AbiParam, value: JsonValue, { cuts, invalid }: Marks): DecodedValue {
  const own = cuts.find((cut) => cut.path === "")
  const nested = cuts.filter((cut) => cut.path !== "")
  const nestedInvalid = invalid.filter((part) => part.path !== "")
  const invalidUtf8 = nestedInvalid.length > 0 ? nestedInvalid : invalid.length > 0 ? (true as const) : undefined
  return {
    name: param.name || null,
    type: canonicalType(param),
    value,
    ...(invalidUtf8 === undefined ? {} : { invalid_utf8: invalidUtf8 }),
    ...(own ? { truncated_from: own.truncated_from } : {}),
    ...(nested.length > 0 ? { truncated: nested } : {}),
  }
}

/**
 * The values the ABI coder read for `params`, as JSON, one `DecodedValue` each: integers as decimal strings,
 * addresses checksummed, bytes as `0x` hex, tuples as objects keyed by name (a list when a component has no name or
 * two share one). `undefined` when a value is not what its type says.
 */
export function toDecodedValues(params: readonly AbiParam[], raws: readonly unknown[]): DecodedValue[] | undefined {
  try {
    return params.map((param, index) => {
      const marks: Marks = { cuts: [], invalid: [] }
      return describedParam(param, jsonOf(param, raws[index], "", marks), marks)
    })
  } catch (error) {
    if (error instanceof Unreadable) return undefined
    throw error
  }
}

/** The decoded value of an indexed dynamic `param`, whose log holds only its `topic`. */
export function hashedValue(param: AbiParam, topic: string): DecodedValue {
  return { name: param.name || null, type: canonicalType(param), value: topic, hashed: true }
}
