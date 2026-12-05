import { bytesToHex } from "@noble/curves/utils.js"
import { parseEvmAddress } from "../evm/address"

/** The ASCII text that tells Circle's forwarder the hook is its own. */
const FORWARD_MAGIC = "cctp-forward"

/** The magic is padded with zeros to this many bytes. */
const MAGIC_BYTES = 24

/** The hook's version, which Circle's forwarder reads as 0. */
const HOOK_VERSION = 0

const UINT32_BYTES = 4
const ADDRESS_BYTES = 20

/** The bytes after the version and the length: the account's address and the destination dex. */
const PAYLOAD_BYTES = ADDRESS_BYTES + UINT32_BYTES

/** The destination dex a hook names for each balance of a Hyperliquid account: the perp balance's is 0, the spot balance's is `0xffffffff`. */
export const HOOK_DEXES = { perp: 0, spot: 0xffffffff } as const

/** The balance of a Hyperliquid account a deposit credits. */
export type HookBalance = keyof typeof HOOK_DEXES

function uint32(value: number): string {
  return value.toString(16).padStart(UINT32_BYTES * 2, "0")
}

/**
 * The 56 bytes a deposit's burn carries as its hook, as `0x` hex, which tell Circle's forwarder where the mint goes:
 * `cctp-forward` padded with zeros to 24 bytes, the version (a `uint32`, 0), the length of what follows (a `uint32`,
 * 24), the Hyperliquid account's 20 bytes and the destination dex (a `uint32`), all big-endian.
 */
export function hookData(account: string, balance: HookBalance): string {
  const magic = bytesToHex(new TextEncoder().encode(FORWARD_MAGIC)).padEnd(MAGIC_BYTES * 2, "0")
  const address = parseEvmAddress(account).slice(2).toLowerCase()
  return `0x${magic}${uint32(HOOK_VERSION)}${uint32(PAYLOAD_BYTES)}${address}${uint32(HOOK_DEXES[balance])}`
}
