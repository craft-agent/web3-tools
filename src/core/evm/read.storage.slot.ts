import { ToolError } from "../errors"
import { WORD_BYTES } from "./abi"
import { isIdentifier } from "./abi.signature"
import {
  EIP1967_ADMIN_SLOT,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  ZOS_ADMIN_SLOT,
  ZOS_IMPLEMENTATION_SLOT,
} from "./proxy"
import { MAX_UINT256 } from "./uint256"

/** The slots a name stands for: the proxy patterns' (their constants are the ones `proxy` reads). */
export const NAMED_SLOTS: Readonly<Record<string, string>> = {
  "eip1967.implementation": EIP1967_IMPLEMENTATION_SLOT,
  "eip1967.admin": EIP1967_ADMIN_SLOT,
  "eip1967.beacon": EIP1967_BEACON_SLOT,
  "zos.implementation": ZOS_IMPLEMENTATION_SLOT,
  "zos.admin": ZOS_ADMIN_SLOT,
}

/** What `slot` names: a position (a number, hex or a named slot), or a variable of the storage layout. */
export type SlotRef = { kind: "position"; position: bigint } | { kind: "variable"; name: string }

const DECIMAL = /^\d+$/
const HEX = /^0x[0-9a-fA-F]+$/

function invalid(slot: string, problem: string): ToolError {
  return new ToolError("invalid_argument", `Method "storage" cannot read \`slot\` ${JSON.stringify(slot)}: ${problem}.`)
}

/**
 * Reads `slot`: a decimal number, `0x` hex of at most 32 bytes, one of the names in `NAMED_SLOTS`, or a variable name
 * (an identifier) for the storage layout to place. Anything else, and a number above 2^256 - 1, is `invalid_argument`.
 */
export function parseSlot(slot: string): SlotRef {
  if (DECIMAL.test(slot)) {
    const position = BigInt(slot)
    if (position > MAX_UINT256) throw invalid(slot, "a slot is at most 2^256 - 1")
    return { kind: "position", position }
  }
  if (HEX.test(slot)) {
    if (slot.length > 2 + WORD_BYTES * 2) throw invalid(slot, "a hex slot is at most 32 bytes")
    return { kind: "position", position: BigInt(slot) }
  }
  if (Object.hasOwn(NAMED_SLOTS, slot)) return { kind: "position", position: BigInt(NAMED_SLOTS[slot] as string) }
  if (isIdentifier(slot)) return { kind: "variable", name: slot }
  const names = Object.keys(NAMED_SLOTS).join(", ")
  throw invalid(slot, `use a decimal number, 0x hex, a named slot (${names}) or a variable name of the verified source`)
}
