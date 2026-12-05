import { numberToBytesBE } from "@noble/curves/utils.js"
import { ToolError } from "../errors"

/** What the venue's actions are made of: no float, no nil and no binary. */
export type MsgpackValue = string | number | boolean | readonly MsgpackValue[] | { [key: string]: MsgpackValue }

/** The first byte of each form, as the MessagePack specification names them. */
const FIXMAP = 0x80
const FIXARRAY = 0x90
const FIXSTR = 0xa0
const FALSE = 0xc2
const TRUE = 0xc3
const STR8 = 0xd9
const STR16 = 0xda
const ARRAY16 = 0xdc
const MAP16 = 0xde

/** The largest count a fixmap and a fixarray hold, and the largest length of a fixstr. */
const FIXMAP_MAX = 15
const FIXARRAY_MAX = 15
const FIXSTR_MAX = 31

const UINT8_MAX = 0xff
const UINT16_MAX = 0xffff

/** The positive fixint ends at 127, the negative one starts at -32. */
const POSITIVE_FIXINT_MAX = 0x7f
const NEGATIVE_FIXINT_MIN = -32

/** The unsigned forms, the smallest first: `uint8` to `uint64`. */
const UNSIGNED_FORMS = [
  { tag: 0xcc, bytes: 1, max: UINT8_MAX },
  { tag: 0xcd, bytes: 2, max: UINT16_MAX },
  { tag: 0xce, bytes: 4, max: 0xffffffff },
  { tag: 0xcf, bytes: 8, max: Number.MAX_SAFE_INTEGER },
]

/** The signed forms, the smallest first: `int8` to `int64`. */
const SIGNED_FORMS = [
  { tag: 0xd0, bytes: 1, min: -0x80 },
  { tag: 0xd1, bytes: 2, min: -0x8000 },
  { tag: 0xd2, bytes: 4, min: -0x80000000 },
  { tag: 0xd3, bytes: 8, min: Number.MIN_SAFE_INTEGER },
]

/** A key JavaScript keeps in numeric order rather than in insertion order, so no map could keep its place. */
const REORDERED_KEY_PATTERN = /^(?:0|[1-9][0-9]*)$/

/** A UTF-16 surrogate with no partner, which Python's encoder refuses and `TextEncoder` would turn into U+FFFD. */
const LONE_SURROGATE_PATTERN = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

function refuse(problem: string): ToolError {
  return new ToolError("internal_error", `The action cannot be packed: ${problem}`)
}

/** The `width` low bytes of `value` in two's complement, big-endian. */
function pushBytes(out: number[], value: number, width: number): void {
  for (const byte of numberToBytesBE(BigInt.asUintN(width * 8, BigInt(value)), width)) out.push(byte)
}

/** A safe integer in the smallest form that holds it. */
function packInteger(out: number[], value: number): void {
  if (value >= NEGATIVE_FIXINT_MIN && value <= POSITIVE_FIXINT_MAX) {
    out.push(value & UINT8_MAX)
    return
  }
  const form =
    value >= 0
      ? UNSIGNED_FORMS.find((candidate) => value <= candidate.max)
      : SIGNED_FORMS.find((candidate) => value >= candidate.min)
  if (form === undefined) throw refuse("an integer is not a safe one.")
  out.push(form.tag)
  pushBytes(out, value, form.bytes)
}

/** The header of an array or map of `count` items: its fix form up to 15 items, else `wideTag` and 2 bytes. */
function packHeader(out: number[], count: number, fix: { tag: number; max: number }, wideTag: number): void {
  if (count <= fix.max) {
    out.push(fix.tag | count)
    return
  }
  if (count > UINT16_MAX) throw refuse(`${count} items are more than a form here holds.`)
  out.push(wideTag)
  pushBytes(out, count, 2)
}

function packString(out: number[], value: string): void {
  if (LONE_SURROGATE_PATTERN.test(value)) throw refuse("a string holds half of a surrogate pair.")
  const bytes = new TextEncoder().encode(value)
  if (bytes.length <= FIXSTR_MAX) {
    out.push(FIXSTR | bytes.length)
  } else if (bytes.length <= UINT8_MAX) {
    out.push(STR8, bytes.length)
  } else if (bytes.length <= UINT16_MAX) {
    out.push(STR16)
    pushBytes(out, bytes.length, 2)
  } else {
    throw refuse(`a string of ${bytes.length} bytes is more than a form here holds.`)
  }
  for (const byte of bytes) out.push(byte)
}

function packValue(out: number[], value: unknown): void {
  switch (typeof value) {
    case "string":
      packString(out, value)
      break
    case "boolean":
      out.push(value ? TRUE : FALSE)
      break
    case "number":
      if (!Number.isSafeInteger(value)) throw refuse("a number is not a safe integer.")
      packInteger(out, value)
      break
    case "object":
      packContainer(out, value)
      break
    default:
      throw refuse(`a value is a ${typeof value}.`)
  }
}

function packContainer(out: number[], value: object | null): void {
  if (Array.isArray(value)) {
    packHeader(out, value.length, { tag: FIXARRAY, max: FIXARRAY_MAX }, ARRAY16)
    for (const item of value) packValue(out, item)
    return
  }
  const prototype = value === null ? undefined : Object.getPrototypeOf(value)
  if (value === null || (prototype !== Object.prototype && prototype !== null)) {
    throw refuse("a value is neither a plain object nor an array.")
  }
  const keys = Object.keys(value)
  packHeader(out, keys.length, { tag: FIXMAP, max: FIXMAP_MAX }, MAP16)
  for (const key of keys) {
    if (REORDERED_KEY_PATTERN.test(key)) throw refuse("a key is a number, which JavaScript would reorder.")
    packString(out, key)
    packValue(out, (value as Record<string, unknown>)[key])
  }
}

/**
 * `value` as Python's `msgpack.packb` writes it, which is the form the venue
 * hashes: map keys in insertion order, each integer in its smallest form, each
 * string by its UTF-8 length. A float, an unsafe integer, `null`, `undefined`,
 * a binary, a string or container too long for its 16-bit form, a lone
 * surrogate and a key JavaScript would reorder are `internal_error`.
 */
export function packMsgpack(value: MsgpackValue): Uint8Array {
  const out: number[] = []
  packValue(out, value)
  return Uint8Array.from(out)
}
