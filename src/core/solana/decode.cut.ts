import { bytesToHex } from "@noble/hashes/utils.js"

/** A decoded string or bytes value, or instruction data, longer than this many bytes is cut to it, and says how long it was. */
export const MAX_VALUE_BYTES = 1024

const UTF8_CONTINUATION_MASK = 0b1100_0000
const UTF8_CONTINUATION = 0b1000_0000

/** Where a part cut to {@link MAX_VALUE_BYTES} sits inside a value, such as `[1].memo`, and its length in bytes before the cut. */
export type CutPart = { path: string; truncated_from: number }

/** `text` cut to {@link MAX_VALUE_BYTES} bytes at a whole character; `truncated_from` is the length in bytes when it was cut. */
export function cutText(text: string): { text: string; truncated_from?: number } {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= MAX_VALUE_BYTES) return { text }
  let end = MAX_VALUE_BYTES
  while (end > 0 && (bytes[end] & UTF8_CONTINUATION_MASK) === UTF8_CONTINUATION) end--
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated_from: bytes.length }
}

/** `bytes` as `0x` hex, cut to {@link MAX_VALUE_BYTES} bytes; `truncated_from` is the length in bytes when it was cut. */
export function cutHex(bytes: Uint8Array): { hex: string; truncated_from?: number } {
  if (bytes.length <= MAX_VALUE_BYTES) return { hex: `0x${bytesToHex(bytes)}` }
  return { hex: `0x${bytesToHex(bytes.subarray(0, MAX_VALUE_BYTES))}`, truncated_from: bytes.length }
}
