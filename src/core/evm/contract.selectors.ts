import { bytesToHex } from "@noble/curves/utils.js"
import { SELECTOR_BYTES } from "./abi.signature"

/** The most selectors that are kept from one contract's code. */
export const MAX_SELECTORS = 120

const PUSH1 = 0x60
const PUSH4 = 0x63
const PUSH32 = 0x7f
const EQ = 0x14

/** The `PUSH4` of a selector is followed by its `EQ` within this many bytes (`DUP2 EQ`, `EQ`, and a few between). */
const EQ_REACH = 4

/** The bytes of data a push opcode carries; 0 for any other opcode. */
function pushedBytes(opcode: number): number {
  return opcode >= PUSH1 && opcode <= PUSH32 ? opcode - PUSH1 + 1 : 0
}

/** Whether an `EQ` opcode starts within `EQ_REACH` bytes from `from`, reading the code as opcodes so push data is skipped. */
function hasEqNear(code: Uint8Array, from: number): boolean {
  for (
    let position = from;
    position < Math.min(from + EQ_REACH, code.length);
    position += 1 + pushedBytes(code[position] as number)
  ) {
    if (code[position] === EQ) return true
  }
  return false
}

/**
 * The 4-byte selectors a contract's runtime `code` compares the calldata against, as `0x` and 8 hex digits, in the
 * order they first appear and each once, at most `MAX_SELECTORS`; `omitted` counts the distinct ones beyond them.
 * A selector is a `PUSH4` that an `EQ` follows within a few bytes, which is how compilers write a dispatcher. The code
 * is read as opcodes, so a byte inside push data is never taken for one. This is a guess: code can hold such a pair
 * that dispatches nothing, and a dispatcher can compare differently.
 */
export function scrapeSelectors(code: Uint8Array): { selectors: string[]; omitted: number } {
  const found = new Set<string>()
  for (let position = 0; position < code.length; position += 1 + pushedBytes(code[position] as number)) {
    if (code[position] !== PUSH4) continue
    const end = position + 1 + SELECTOR_BYTES
    if (end <= code.length && hasEqNear(code, end)) found.add(`0x${bytesToHex(code.subarray(position + 1, end))}`)
  }
  const all = [...found]
  return { selectors: all.slice(0, MAX_SELECTORS), omitted: Math.max(all.length - MAX_SELECTORS, 0) }
}
