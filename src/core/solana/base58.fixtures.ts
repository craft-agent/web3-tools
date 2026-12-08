import { bytesToHex } from "@noble/hashes/utils.js"

/** The base58 digits, in order, as Bitcoin and Solana write them. */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

const RADIX = BigInt(ALPHABET.length)

/**
 * The base58 of `bytes`, of any length: each leading zero byte a `1`, and the rest a big-endian number. The shared
 * codec encodes at most 2048 bytes, so a test that needs longer text builds it here; `base58.test.ts` checks this
 * against the codec where the codec takes the input.
 */
export function encodeBase58(bytes: Uint8Array): string {
  const zeros = bytes.findIndex((byte) => byte !== 0)
  const leading = zeros === -1 ? bytes.length : zeros
  let value = BigInt(`0x0${bytesToHex(bytes.subarray(leading))}`)
  let digits = ""
  while (value > 0n) {
    digits = ALPHABET[Number(value % RADIX)] + digits
    value /= RADIX
  }
  return ALPHABET[0].repeat(leading) + digits
}

/** `length` bytes of a pattern that is the same on every run and has no zero byte, so a decoder cannot lose one. */
export function patternBytes(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => 1 + ((index * 7 + (index >> 8)) % 255))
}
