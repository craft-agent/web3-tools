import { base58 } from "@scure/base"
import type { JsonValue } from "../errors"
import { isPlainObject } from "../rpc/mask"
import { SOLANA_ADDRESS_BYTES } from "./address"
import { cutHex, cutText, type CutPart } from "./decode.cut"
import type { IdlField } from "./idl.types"

/** The most values (every field, element and variant counts one) one instruction's arguments may hold. */
const MAX_NODES = 10_000

/** The deepest a value may nest, by type. */
const MAX_DEPTH = 24

const U8_BYTES = 1
const U32_BYTES = 4
const BITS_PER_BYTE = 8

/** The longest type name an error quotes back. */
const MAX_TYPE_NAME_CHARS = 40

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

/** The integer types and their widths in bytes; a type that starts with `i` is signed. */
const INTEGER_BYTES: Readonly<Record<string, number>> = {
  u8: 1,
  i8: 1,
  u16: 2,
  i16: 2,
  u32: 4,
  i32: 4,
  u64: 8,
  i64: 8,
  u128: 16,
  i128: 16,
  u256: 32,
  i256: 32,
}

/** The data does not decode as the IDL's types say, or holds more than the bounds allow; the message says what. */
export class BorshError extends Error {}

/** The value of each argument by name, what was cut inside them and how many bytes were left over. */
export type BorshArgs = { args: Record<string, JsonValue>; truncated: CutPart[]; trailing: number }

function fail(message: string): never {
  throw new BorshError(message)
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** The decoder: bytes read front to back, the IDL's defined types, and a count that bounds the work. */
class Decoder {
  #position = 0
  #nodes = 0
  readonly truncated: CutPart[] = []

  constructor(
    private readonly bytes: Uint8Array,
    private readonly types: ReadonlyMap<string, unknown>,
  ) {}

  get trailing(): number {
    return this.bytes.length - this.#position
  }

  #take(length: number, what: string): Uint8Array {
    if (this.#position + length > this.bytes.length) {
      fail(`${what} needs ${length} bytes at byte ${this.#position}, and the data ends at ${this.bytes.length}`)
    }
    const taken = this.bytes.subarray(this.#position, this.#position + length)
    this.#position += length
    return taken
  }

  #count(): void {
    if (++this.#nodes > MAX_NODES) fail(`the arguments hold more than ${MAX_NODES} values`)
  }

  #length(what: string): number {
    return viewOf(this.#take(U32_BYTES, what)).getUint32(0, true)
  }

  #integer(type: string): JsonValue {
    const width = INTEGER_BYTES[type]
    const bytes = this.#take(width, type)
    let value = 0n
    for (let index = width - 1; index >= 0; index--) value = (value << 8n) | BigInt(bytes[index])
    if (type.startsWith("i")) value = BigInt.asIntN(width * BITS_PER_BYTE, value)
    return value >= -MAX_SAFE && value <= MAX_SAFE ? Number(value) : value.toString()
  }

  #float(width: 4 | 8): JsonValue {
    const view = viewOf(this.#take(width, `f${width * BITS_PER_BYTE}`))
    const value = width === 4 ? view.getFloat32(0, true) : view.getFloat64(0, true)
    return Number.isFinite(value) ? value : String(value)
  }

  #string(path: string): JsonValue {
    const bytes = this.#take(this.#length("a string's length"), "a string")
    let text: string
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch {
      return fail(`the string at ${path} is not UTF-8`)
    }
    const { text: shown, truncated_from } = cutText(text)
    if (truncated_from !== undefined) this.truncated.push({ path, truncated_from })
    return shown
  }

  #bytes(length: number, path: string): JsonValue {
    const { hex, truncated_from } = cutHex(this.#take(length, "bytes"))
    if (truncated_from !== undefined) this.truncated.push({ path, truncated_from })
    return hex
  }

  #flag(what: string): boolean {
    const byte = this.#take(U8_BYTES, what)[0]
    if (byte > 1) fail(`${what} is ${byte}, not 0 or 1`)
    return byte === 1
  }

  #list(element: unknown, length: number, path: string, depth: number): JsonValue {
    if (element === "u8") return this.#bytes(length, path)
    const items: JsonValue[] = []
    for (let index = 0; index < length; index++) {
      this.#count()
      items.push(this.value(element, `${path}[${index}]`, depth + 1))
    }
    return items
  }

  #fields(fields: unknown, path: string, depth: number): JsonValue {
    if (!Array.isArray(fields)) return {}
    this.#count()
    if (fields.every((field) => isPlainObject(field) && typeof field.name === "string")) {
      return Object.fromEntries(
        (fields as IdlField[]).map((field) => [field.name, this.value(field.type, `${path}.${field.name}`, depth + 1)]),
      )
    }
    return fields.map((field, index) => this.value(field, `${path}[${index}]`, depth + 1))
  }

  #defined(reference: unknown, path: string, depth: number): JsonValue {
    const name = isPlainObject(reference) ? reference.name : reference
    if (typeof name !== "string") return fail("a defined type has no name")
    if (isPlainObject(reference) && Array.isArray(reference.generics) && reference.generics.length > 0) {
      return fail(`the type ${name} is generic, which is not decoded`)
    }
    const definition = this.types.get(name)
    if (!isPlainObject(definition)) return fail(`the type ${name} is not defined in the IDL`)
    if (definition.kind === "struct") return this.#fields(definition.fields, path, depth)
    if (definition.kind === "type") return this.value(definition.alias, path, depth + 1)
    if (definition.kind !== "enum" || !Array.isArray(definition.variants))
      return fail(`the type ${name} is not decoded`)
    const index = this.#take(U8_BYTES, `the variant of ${name}`)[0]
    const variant: unknown = definition.variants[index]
    if (!isPlainObject(variant) || typeof variant.name !== "string") return fail(`${name} has no variant ${index}`)
    if (!Array.isArray(variant.fields) || variant.fields.length === 0) return { variant: variant.name }
    return { variant: variant.name, fields: this.#fields(variant.fields, path, depth) }
  }

  /** The value of `type` at the current position, as JSON. `path` names where it sits, for what is cut. */
  value(type: unknown, path: string, depth = 0): JsonValue {
    if (depth > MAX_DEPTH) fail(`the arguments nest deeper than ${MAX_DEPTH} types`)
    if (typeof type === "string") {
      if (Object.hasOwn(INTEGER_BYTES, type)) return this.#integer(type)
      if (type === "bool") return this.#flag("a bool")
      if (type === "f32") return this.#float(4)
      if (type === "f64") return this.#float(8)
      if (type === "string") return this.#string(path)
      if (type === "bytes") return this.#bytes(this.#length("the length of bytes"), path)
      if (type === "pubkey" || type === "publicKey") return base58.encode(this.#take(SOLANA_ADDRESS_BYTES, "a pubkey"))
      return fail(`the type ${type.slice(0, MAX_TYPE_NAME_CHARS)} is not decoded`)
    }
    if (!isPlainObject(type)) return fail("a type of the IDL is not one this decodes")
    if ("defined" in type) return this.#defined(type.defined, path, depth)
    if ("option" in type) return this.#flag("an option's tag") ? this.value(type.option, path, depth + 1) : null
    if ("coption" in type) {
      const tag = this.#length("a coption's tag")
      if (tag > 1) fail(`a coption's tag is ${tag}, not 0 or 1`)
      return tag === 1 ? this.value(type.coption, path, depth + 1) : null
    }
    if ("vec" in type) return this.#list(type.vec, this.#length("the length of a vec"), path, depth)
    const [element, length] = Array.isArray(type.array) ? type.array : []
    if (Number.isInteger(length) && length >= 0) return this.#list(element, length as number, path, depth)
    return fail("a type of the IDL is not one this decodes")
  }
}

/**
 * The arguments `fields` describe, read from `bytes` as Borsh: integers up to 2^53 as numbers and above as decimal
 * strings, floats as numbers, `u8` vectors and arrays and `bytes` as `0x` hex, public keys as base58, structs as
 * objects by field name (tuples as lists), enums as `{ variant, fields? }` and options as the value or `null`.
 * Strings and bytes over 1024 bytes are cut and named in `truncated`; `trailing` counts the bytes left after the last
 * argument. Data that does not decode as the types say, a type this does not decode and values past the bounds
 * (10,000 values, 24 levels) throw a {@link BorshError} that says what is wrong.
 */
export function decodeBorshArgs(
  fields: readonly IdlField[],
  bytes: Uint8Array,
  types: ReadonlyMap<string, unknown>,
): BorshArgs {
  const decoder = new Decoder(bytes, types)
  const entries = fields.map((field): [string, JsonValue] => [field.name, decoder.value(field.type, field.name)])
  return { args: Object.fromEntries(entries), truncated: decoder.truncated, trailing: decoder.trailing }
}
