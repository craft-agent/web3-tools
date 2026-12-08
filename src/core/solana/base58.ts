import { hexToBytes } from "@noble/hashes/utils.js"
import { base58 } from "@scure/base"

/** The most characters of base58 text the shared codec decodes; it throws on longer text. */
export const CODEC_MAX_BASE58_CHARS = 4096

/** The most characters of base58 text {@link base58Bytes} decodes. */
export const MAX_BASE58_CHARS = 16384

/** The base58 digits, in order, as Bitcoin and Solana write them. */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

const RADIX = BigInt(ALPHABET.length)

const DIGITS = new Map(Array.from(ALPHABET, (digit, value) => [digit, BigInt(value)]))

/**
 * The bytes the base58 `text` holds, for text of any length up to {@link MAX_BASE58_CHARS}. The shared codec decodes
 * at most {@link CODEC_MAX_BASE58_CHARS} characters (about 2990 bytes) and throws on more, and two inputs are longer: a
 * version 1 transaction is up to 4096 bytes, and the instruction data of a transaction's record is up to 10240 bytes
 * for an inner instruction (the runtime's limit for a cross-program call), which comes to under 14000 characters;
 * the cap leaves room above that. Text the codec takes goes to it unchanged; longer text is decoded here, each
 * leading `1` a zero byte and the rest a big-endian number. A character outside the alphabet and text over the cap
 * throw an `Error`.
 */
export function base58Bytes(text: string): Uint8Array {
  if (text.length <= CODEC_MAX_BASE58_CHARS) return base58.decode(text)
  if (text.length > MAX_BASE58_CHARS) throw new Error("invalid length")
  const zeros = text.length - text.replace(/^1+/, "").length
  let value = 0n
  for (const digit of text.slice(zeros)) {
    const place = DIGITS.get(digit)
    if (place === undefined) throw new Error(`invalid base58 character "${digit}"`)
    value = value * RADIX + place
  }
  const hex = value.toString(16)
  const rest = value === 0n ? new Uint8Array() : hexToBytes(hex.length % 2 === 0 ? hex : `0${hex}`)
  const bytes = new Uint8Array(zeros + rest.length)
  bytes.set(rest, zeros)
  return bytes
}
