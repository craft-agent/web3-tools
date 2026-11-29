import { ToolError } from "../errors"
import { isPlainObject } from "../rpc/mask"
import { bytesOfHex } from "./abi"
import { parseEvmAddress } from "./address"
import { canonicalType, splitArray } from "./abi.signature"
import type { AbiParam } from "./abi.types"

/**
 * What the ABI coder takes for one value: an integer, a flag, an address as lower case hex, bytes (a `string` as its
 * UTF-8 bytes, which encode alike), or a list for an array or a tuple.
 */
export type AbiValue = bigint | boolean | string | Uint8Array | AbiValue[]

/** A decimal integer given as text may have at most this many characters (`uint256`'s largest has 78 digits). */
const MAX_INTEGER_TEXT = 80

/** How much of a value an error quotes back. */
const MAX_QUOTED_CHARS = 40

const DECIMAL_PATTERN = /^-?\d+$/
const HEX_INTEGER_PATTERN = /^0x[0-9a-fA-F]+$/
const INT_PATTERN = /^(u?)int(\d+)$/
const FIXED_BYTES_PATTERN = /^bytes(\d+)$/
const FUNCTION_BYTES = 24

function describe(value: unknown): string {
  if (typeof value === "string") {
    const shown = value.length > MAX_QUOTED_CHARS ? `${value.slice(0, MAX_QUOTED_CHARS)}…` : value
    return JSON.stringify(shown)
  }
  if (Array.isArray(value)) return "a list"
  if (isPlainObject(value)) return "an object"
  return String(value)
}

function refuse(path: string, expected: string, given: unknown): ToolError {
  return new ToolError("invalid_argument", `${path} must be ${expected}; got ${describe(given)}.`)
}

function integerRange(bits: bigint, signed: boolean): { min: bigint; max: bigint; text: string } {
  if (signed) {
    return { min: -(2n ** (bits - 1n)), max: 2n ** (bits - 1n) - 1n, text: `-2^${bits - 1n} to 2^${bits - 1n}-1` }
  }
  return { min: 0n, max: 2n ** bits - 1n, text: `0 to 2^${bits}-1` }
}

function integerOf(value: unknown, path: string, type: string, signed: boolean, bits: bigint): bigint {
  const range = integerRange(bits, signed)
  const expected = `a ${type} (a decimal string, 0x hex or safe integer, from ${range.text})`
  let result: bigint
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw refuse(path, `${expected}; pass a larger one as a decimal string`, value)
    result = BigInt(value)
  } else if (typeof value === "string" && value.length <= MAX_INTEGER_TEXT) {
    const isDecimal = DECIMAL_PATTERN.test(value) && (signed || !value.startsWith("-"))
    if (!isDecimal && !HEX_INTEGER_PATTERN.test(value)) throw refuse(path, expected, value)
    result = BigInt(value)
  } else {
    throw refuse(path, expected, value)
  }
  if (result < range.min || result > range.max) throw refuse(path, expected, value)
  return result
}

function bytesOf(value: unknown, path: string, expected: string, length?: number): Uint8Array {
  const bytes = bytesOfHex(value)
  if (bytes === undefined || (length !== undefined && bytes.length !== length)) throw refuse(path, expected, value)
  return bytes
}

function addressOf(value: unknown, path: string): string {
  const expected = "an EVM address (0x and 40 hex digits, with its EIP-55 capitals when it has both cases)"
  if (typeof value !== "string") throw refuse(path, expected, value)
  try {
    return parseEvmAddress(value).toLowerCase()
  } catch {
    throw refuse(path, expected, value)
  }
}

function tupleOf(param: AbiParam, value: unknown, path: string): AbiValue[] {
  const components = param.components ?? []
  const expected = `a tuple of ${components.length} (${components.map(canonicalType).join(",")})`
  if (Array.isArray(value)) {
    if (value.length !== components.length) throw refuse(path, `${expected}, as a list of that length`, value)
    return components.map((component, index) => coerce(component, value[index], `${path}[${index}]`))
  }
  if (!isPlainObject(value)) throw refuse(path, `${expected}, as a list or an object keyed by component name`, value)
  const names = components.map((component) => component.name)
  if (names.some((name) => name === undefined || name === "")) {
    throw refuse(path, `${expected}, as a list: its components have no names`, value)
  }
  for (const key of Object.keys(value)) {
    if (!names.includes(key))
      throw refuse(`${path}.${key}`, `a component of the tuple (${names.join(", ")})`, value[key])
  }
  return components.map((component) => {
    const name = component.name as string
    if (!Object.hasOwn(value, name)) throw refuse(`${path}.${name}`, "given", undefined)
    return coerce(component, value[name], `${path}.${name}`)
  })
}

function coerce(param: AbiParam, value: unknown, path: string): AbiValue {
  const array = splitArray(param.type)
  if (array) {
    const type = canonicalType(param)
    const expected = array.length === null ? `a list (${type})` : `a list of ${array.length} (${type})`
    if (!Array.isArray(value) || (array.length !== null && value.length !== array.length)) {
      throw refuse(path, expected, value)
    }
    const element = { ...param, type: array.element }
    return value.map((item: unknown, index) => coerce(element, item, `${path}[${index}]`))
  }
  const { type } = param
  if (type === "tuple") return tupleOf(param, value, path)
  if (type === "address") return addressOf(value, path)
  if (type === "bool") {
    if (typeof value !== "boolean") throw refuse(path, "a bool (true or false)", value)
    return value
  }
  if (type === "string") {
    if (typeof value !== "string") throw refuse(path, "a string", value)
    return new TextEncoder().encode(value)
  }
  if (type === "bytes") return bytesOf(value, path, "bytes (0x and whole bytes of hex digits)")
  if (type === "function") {
    return bytesOf(value, path, `a function (0x and ${FUNCTION_BYTES * 2} hex digits)`, FUNCTION_BYTES)
  }
  const fixed = FIXED_BYTES_PATTERN.exec(type)
  if (fixed) {
    const length = Number(fixed[1])
    return bytesOf(value, path, `a ${type} (0x and ${length * 2} hex digits)`, length)
  }
  const int = INT_PATTERN.exec(type)
  if (int) return integerOf(value, path, type, int[1] === "", BigInt(int[2] as string))
  throw new ToolError("invalid_argument", `${path} has the type "${type}", which cannot be encoded.`)
}

/**
 * `args` (a JSON list: integers as decimal strings, `0x` hex or safe numbers, addresses checked, `bytes` as hex,
 * arrays as lists, tuples as lists or as objects keyed by component name) as the values the ABI coder takes for
 * `params`. A wrong count, or an argument of the wrong type or outside its range (`uint8`, `bytes4`), is
 * `invalid_argument` naming where it is (`args[1][0].amount`) and what it must be.
 */
export function coerceArgs(params: readonly AbiParam[], args: unknown): AbiValue[] {
  const types = params.map(canonicalType).join(",")
  if (!Array.isArray(args)) throw refuse("args", `a list of ${params.length} (${types})`, args)
  if (args.length !== params.length) {
    throw new ToolError(
      "invalid_argument",
      `Expected ${params.length} argument${params.length === 1 ? "" : "s"} (${types}), got ${args.length}.`,
    )
  }
  return params.map((param, index) => coerce(param, args[index], `args[${index}]`))
}
