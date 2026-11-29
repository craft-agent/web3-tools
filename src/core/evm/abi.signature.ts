import { bytesToHex } from "@noble/curves/utils.js"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { ToolError } from "../errors"
import type { AbiItem, AbiItemType, AbiParam, StateMutability } from "./abi.types"

/** A signature longer than this many characters is refused: names in a signature database are anyone's. */
const MAX_SIGNATURE_CHARS = 2048

/** Tuples nest at most this deep in a signature. */
export const MAX_NESTING = 8

/** An array's length has at most this many digits. */
const MAX_LENGTH_DIGITS = 9

/** The longest text an error quotes back; a longer one is reported by its length. */
const MAX_QUOTED_CHARS = 100

/** The byte length of a function or error selector. */
export const SELECTOR_BYTES = 4

const NAME = "[A-Za-z_$][A-Za-z0-9_$]*"
const HEAD_PATTERN = new RegExp(`^(?:(function|event|error)\\s+)?(${NAME})\\s*\\(`)
const TYPE_PATTERN = new RegExp(`^(${NAME})((?:\\[\\d*\\])*)`)
const NAME_PATTERN = new RegExp(`^${NAME}$`)
const TUPLE_HEAD_PATTERN = /^(?:tuple\s*)?\(/
const SUFFIX_PATTERN = /^(?:\[\d*\])*/
const WORD_PATTERN = /^[A-Za-z]+/
const ARRAY_PATTERN = /^(.*)\[(\d*)\]$/
const FIXED_BYTES_PATTERN = /^bytes([1-9]\d?)$/
const INT_PATTERN = /^(u?int)(?:([1-9]\d{0,2}))?$/

const PLAIN_TYPES: ReadonlySet<string> = new Set(["address", "bool", "string", "bytes", "function"])
export const MUTABILITIES: ReadonlySet<string> = new Set([
  "pure",
  "view",
  "payable",
  "nonpayable",
] satisfies StateMutability[])
const IGNORED_WORDS: ReadonlySet<string> = new Set(["external", "public", "internal", "virtual", "override"])
const DATA_LOCATIONS: ReadonlySet<string> = new Set(["memory", "calldata", "storage", "payable"])

const MAX_FIXED_BYTES = 32
const MAX_INT_BITS = 256
const BITS_PER_BYTE = 8

/** `type` as the canonical elementary type (`uint` is `uint256`), or `undefined` when it is not one. */
export function elementaryType(type: string): string | undefined {
  if (PLAIN_TYPES.has(type)) return type
  const fixed = FIXED_BYTES_PATTERN.exec(type)
  if (fixed) return Number(fixed[1]) <= MAX_FIXED_BYTES ? type : undefined
  const int = INT_PATTERN.exec(type)
  if (!int) return undefined
  if (int[2] === undefined) return `${int[1]}${MAX_INT_BITS}`
  const bits = Number(int[2])
  return bits % BITS_PER_BYTE === 0 && bits <= MAX_INT_BITS ? type : undefined
}

/** The outermost array of `type`: its element type and length (`null` for a dynamic array); `undefined` when it is no array. */
export function splitArray(type: string): { element: string; length: number | null } | undefined {
  const match = ARRAY_PATTERN.exec(type)
  if (!match) return undefined
  return { element: match[1] as string, length: match[2] === "" ? null : Number(match[2]) }
}

/** Whether `name` is a Solidity identifier, which a parameter or an item may be called. */
export function isIdentifier(name: string): boolean {
  return NAME_PATTERN.test(name)
}

function quoted(text: string): string {
  return text.length > MAX_QUOTED_CHARS ? `(${text.length} characters)` : `"${text}"`
}

function bad(text: string, problem: string): ToolError {
  return new ToolError("invalid_argument", `Cannot read ${quoted(text)} as a signature: ${problem}.`)
}

/** The index of the `)` that closes the `(` at `open`. */
function matching(text: string, open: number, source: string): number {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if (text[index] === "(") depth++
    else if (text[index] === ")" && --depth === 0) return index
  }
  throw bad(source, "the parentheses do not match")
}

/** `inner` split at its top-level commas; no parameter at all for an empty text. */
function splitParams(inner: string, source: string): string[] {
  if (inner.trim() === "") return []
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index]
    if (char === "(") depth++
    else if (char === ")") depth--
    else if (char === "," && depth === 0) {
      parts.push(inner.slice(from, index))
      from = index + 1
    }
  }
  parts.push(inner.slice(from))
  if (parts.some((part) => part.trim() === "")) throw bad(source, "a parameter is empty")
  return parts
}

function checkSuffix(suffix: string, source: string): void {
  for (const [, digits] of suffix.matchAll(/\[(\d*)\]/g)) {
    if (digits === undefined || digits === "") continue
    if (digits.length > MAX_LENGTH_DIGITS || Number(digits) < 1) {
      throw bad(source, `an array length must be from 1 to ${"9".repeat(MAX_LENGTH_DIGITS)}`)
    }
  }
}

/** What follows a parameter's type: its `indexed` mark, its data location and its name. */
function parseTrailer(rest: string, allowIndexed: boolean, source: string): { name?: string; indexed?: true } {
  let name: string | undefined
  let indexed = false
  for (const token of rest.split(/\s+/).filter((part) => part !== "")) {
    if (token === "indexed") {
      if (!allowIndexed) throw bad(source, '"indexed" belongs to the fields of an event')
      if (indexed || name !== undefined) throw bad(source, '"indexed" comes once, before the name')
      indexed = true
    } else if (DATA_LOCATIONS.has(token)) {
      if (name !== undefined) throw bad(source, `"${token}" comes before the name`)
    } else if (NAME_PATTERN.test(token)) {
      if (name !== undefined) throw bad(source, "a parameter has two names")
      name = token
    } else {
      throw bad(source, `unexpected "${token}" in a parameter`)
    }
  }
  return { ...(name === undefined ? {} : { name }), ...(indexed ? { indexed: true as const } : {}) }
}

function parseParam(text: string, allowIndexed: boolean, depth: number, source: string): AbiParam {
  if (depth > MAX_NESTING) throw bad(source, `tuples nest deeper than ${MAX_NESTING}`)
  let rest = text.trim()
  let type: string
  let components: AbiParam[] | undefined
  const tuple = TUPLE_HEAD_PATTERN.exec(rest)
  if (tuple) {
    const open = tuple[0].length - 1
    const close = matching(rest, open, source)
    components = splitParams(rest.slice(open + 1, close), source).map((part) =>
      parseParam(part, false, depth + 1, source),
    )
    if (components.length === 0) throw bad(source, "a tuple has no components")
    rest = rest.slice(close + 1)
    const suffix = (SUFFIX_PATTERN.exec(rest) as RegExpExecArray)[0]
    checkSuffix(suffix, source)
    type = `tuple${suffix}`
    rest = rest.slice(suffix.length)
  } else {
    const match = TYPE_PATTERN.exec(rest)
    if (!match) throw bad(source, `${quoted(rest)} is not a type`)
    const base = elementaryType(match[1] as string)
    if (base === undefined) throw bad(source, `unknown type "${match[1]}"`)
    checkSuffix(match[2] as string, source)
    type = `${base}${match[2]}`
    rest = rest.slice(match[0].length)
  }
  const { name, indexed } = parseTrailer(rest, allowIndexed, source)
  return {
    ...(name === undefined ? {} : { name }),
    type,
    ...(indexed ? { indexed } : {}),
    ...(components ? { components } : {}),
  }
}

function parseParams(inner: string, allowIndexed: boolean, source: string): AbiParam[] {
  return splitParams(inner, source).map((part) => parseParam(part, allowIndexed, 0, source))
}

function parseFunctionTail(tail: string, source: string): { outputs: AbiParam[]; stateMutability?: StateMutability } {
  let rest = tail.trim()
  let outputs: AbiParam[] | undefined
  let stateMutability: StateMutability | undefined
  const takeOutputs = (): void => {
    if (outputs !== undefined) throw bad(source, "the return values are given twice")
    const close = matching(rest, 0, source)
    outputs = parseParams(rest.slice(1, close), false, source)
    rest = rest.slice(close + 1).trim()
  }
  while (rest !== "") {
    if (rest.startsWith("(")) {
      takeOutputs()
      continue
    }
    const word = WORD_PATTERN.exec(rest)?.[0]
    if (word === undefined)
      throw bad(source, `unexpected ${quoted(rest.slice(0, MAX_QUOTED_CHARS))} after the parameters`)
    rest = rest.slice(word.length).trim()
    if (word === "returns") {
      if (!rest.startsWith("(")) throw bad(source, '"returns" is followed by a parenthesised list')
      takeOutputs()
    } else if (MUTABILITIES.has(word)) {
      if (stateMutability !== undefined) throw bad(source, "two state mutabilities")
      stateMutability = word as StateMutability
    } else if (!IGNORED_WORDS.has(word)) {
      throw bad(source, `unexpected "${word}" after the parameters`)
    }
  }
  return { outputs: outputs ?? [], ...(stateMutability === undefined ? {} : { stateMutability }) }
}

/**
 * The ABI item a human signature names: `transfer(address,uint256)`,
 * `function balanceOf(address owner) view returns (uint256)`, `balanceOf(address)(uint256)`,
 * `event Transfer(address indexed from, address indexed to, uint256 value)`, `error Unauthorized(address)`, with
 * tuples as `f((uint256,address)[],bytes32)`. Without `function`, `event` or `error` the item is `defaultKind`.
 * Anything else is `invalid_argument` saying what is wrong; a text of more than 2048 characters is refused.
 */
export function parseSignature(text: string, defaultKind: AbiItemType = "function"): AbiItem {
  if (text.length > MAX_SIGNATURE_CHARS) {
    throw bad(text, `it is longer than ${MAX_SIGNATURE_CHARS} characters`)
  }
  const source = text.trim()
  const head = HEAD_PATTERN.exec(source)
  if (!head) throw bad(text, 'expected a name followed by "(", as in transfer(address,uint256)')
  const kind = (head[1] as AbiItemType | undefined) ?? defaultKind
  const name = head[2] as string
  const open = head[0].length - 1
  const close = matching(source, open, text)
  const inputs = parseParams(source.slice(open + 1, close), kind === "event", text)
  const tail = source.slice(close + 1).trim()
  if (kind === "function") return { type: kind, name, inputs, ...parseFunctionTail(tail, text) }
  if (kind === "event") {
    if (tail !== "" && tail !== "anonymous") throw bad(text, `unexpected ${quoted(tail)} after the fields`)
    return { type: kind, name, inputs, ...(tail === "" ? {} : { anonymous: true }) }
  }
  if (tail !== "") throw bad(text, `unexpected ${quoted(tail)} after the parameters`)
  return { type: kind, name, inputs }
}

/** The canonical type of `param`: a tuple as `(uint256,address)`, array suffixes kept. */
export function canonicalType(param: AbiParam): string {
  if (!param.type.startsWith("tuple")) return param.type
  return `(${(param.components ?? []).map(canonicalType).join(",")})${param.type.slice("tuple".length)}`
}

/** The canonical signature of `item`, such as `transfer(address,uint256)`; an event's `indexed` marks are not part of it. */
export function canonicalSignature(item: AbiItem): string {
  return `${item.name}(${item.inputs.map(canonicalType).join(",")})`
}

function hashOf(item: AbiItem): Uint8Array {
  return keccak_256(new TextEncoder().encode(canonicalSignature(item)))
}

/** The 4-byte selector of a function or an error, as `0x` and 8 lower case hex digits. */
export function itemSelector(item: AbiItem): string {
  return `0x${bytesToHex(hashOf(item).subarray(0, SELECTOR_BYTES))}`
}

/** The first topic of an event, as `0x` and 64 lower case hex digits. */
export function itemTopic(item: AbiItem): string {
  return `0x${bytesToHex(hashOf(item))}`
}

/** Whether a log holds only the hash of an indexed `param`: a `string`, `bytes`, array or tuple. */
export function isHashedWhenIndexed(param: AbiParam): boolean {
  return param.type === "string" || param.type === "bytes" || param.type.endsWith("]") || param.type === "tuple"
}
