import { base58 } from "@scure/base"
import type { JsonValue } from "../errors"
import { SOLANA_ADDRESS_BYTES } from "./address"
import { cutText, type CutPart } from "./decode.cut"

const U16_BYTES = 2
/** The width of a u32, the tag of the programs that number their instructions with one. */
export const U32_BYTES = 4
const U64_BYTES = 8

/** The data of a known instruction does not hold what the instruction needs; the message says what is missing. */
export class DataShort extends Error {}

/** The arguments of a known instruction by name: integers above 32 bits as decimal strings, addresses as base58. */
export type KnownArgs = Record<string, JsonValue>

/** Reads the little-endian fields of an instruction's data front to back. */
export class Cursor {
  #position = 0
  /** What was cut to 1024 bytes while reading, by where it sits in the arguments. */
  readonly truncated: CutPart[] = []

  constructor(private readonly bytes: Uint8Array) {}

  /** The bytes not read yet. */
  get remaining(): number {
    return this.bytes.length - this.#position
  }

  take(length: number, what: string): Uint8Array {
    if (length > this.remaining) {
      throw new DataShort(
        `The data ends before ${what}: it needs ${length} bytes at byte ${this.#position}, and has ${this.remaining}.`,
      )
    }
    const taken = this.bytes.subarray(this.#position, this.#position + length)
    this.#position += length
    return taken
  }

  private view(length: number, what: string): DataView {
    const taken = this.take(length, what)
    return new DataView(taken.buffer, taken.byteOffset, taken.byteLength)
  }

  u8(what: string): number {
    return this.take(1, what)[0]
  }

  u16(what: string): number {
    return this.view(U16_BYTES, what).getUint16(0, true)
  }

  u32(what: string): number {
    return this.view(U32_BYTES, what).getUint32(0, true)
  }

  /** A u64 as decimal digits, which any amount fits. */
  u64(what: string): string {
    return this.view(U64_BYTES, what).getBigUint64(0, true).toString()
  }

  pubkey(what: string): string {
    return base58.encode(this.take(SOLANA_ADDRESS_BYTES, what))
  }

  /** The one-byte tag of an option: whether a value follows. */
  private hasValue(what: string): boolean {
    const tag = this.u8(`the tag of ${what}`)
    if (tag > 1) throw new DataShort(`The tag of ${what} is ${tag}, not 0 or 1.`)
    return tag === 1
  }

  /** An option with a one-byte tag, as the Token programs pack it: the address, or `null`. */
  optionalPubkey(what: string): string | null {
    return this.hasValue(what) ? this.pubkey(what) : null
  }

  /** An option with a one-byte tag holding a u64: the digits, or `null`. */
  optionalU64(what: string): string | null {
    return this.hasValue(what) ? this.u64(what) : null
  }

  /** A string as bincode writes it: a u64 length, then UTF-8; cut at 1024 bytes, with `path` naming it. */
  text(what: string, path: string): string {
    const length = Number(this.view(U64_BYTES, `the length of ${what}`).getBigUint64(0, true))
    return this.utf8(this.take(length, what), what, path)
  }

  /** All the rest of the data as UTF-8, cut at 1024 bytes, with `path` naming it. */
  restText(what: string, path: string): string {
    return this.utf8(this.rest(), what, path)
  }

  private utf8(bytes: Uint8Array, what: string, path: string): string {
    let text: string
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch {
      throw new DataShort(`${what[0].toUpperCase()}${what.slice(1)} is not UTF-8.`)
    }
    const { text: shown, truncated_from } = cutText(text)
    if (truncated_from !== undefined) this.truncated.push({ path, truncated_from })
    return shown
  }

  /** The rest of the data. */
  rest(): Uint8Array {
    return this.take(this.remaining, "the rest")
  }
}
