import { keccak_256 } from "@noble/hashes/sha3.js"
import { bytesToHex, hexToBytes } from "@noble/curves/utils.js"
import { word } from "./abi"
import type { FakeEvmChain } from "./testing"

/** The types of a solc storage layout, by the id the compiler gives. */
const TYPES = {
  t_address: { encoding: "inplace", label: "address", numberOfBytes: "20" },
  t_bool: { encoding: "inplace", label: "bool", numberOfBytes: "1" },
  t_uint8: { encoding: "inplace", label: "uint8", numberOfBytes: "1" },
  t_int16: { encoding: "inplace", label: "int16", numberOfBytes: "2" },
  t_bytes4: { encoding: "inplace", label: "bytes4", numberOfBytes: "4" },
  t_uint256: { encoding: "inplace", label: "uint256", numberOfBytes: "32" },
  t_string_storage: { encoding: "bytes", label: "string", numberOfBytes: "32" },
  t_bytes_storage: { encoding: "bytes", label: "bytes", numberOfBytes: "32" },
  t_mapping: { encoding: "mapping", label: "mapping(address => uint256)", numberOfBytes: "32" },
  t_array_dyn: { encoding: "dynamic_array", label: "uint256[]", numberOfBytes: "32" },
  t_struct: { encoding: "inplace", label: "struct Vault.Info", numberOfBytes: "64" },
  t_enum: { encoding: "inplace", label: "enum Vault.Status", numberOfBytes: "1" },
  t_contract: { encoding: "inplace", label: "contract IToken", numberOfBytes: "20" },
}

/** Where each variable of `VAULT_LAYOUT` sits: its name, the id of its type, its slot and its byte offset in the slot. */
const VARIABLES: [string, keyof typeof TYPES, number, number][] = [
  ["owner", "t_address", 0, 0],
  ["paused", "t_bool", 0, 20],
  ["level", "t_uint8", 0, 21],
  ["delta", "t_int16", 0, 22],
  ["tag", "t_bytes4", 0, 24],
  ["supply", "t_uint256", 1, 0],
  ["title", "t_string_storage", 2, 0],
  ["longTitle", "t_string_storage", 3, 0],
  ["blob", "t_bytes_storage", 4, 0],
  ["balances", "t_mapping", 5, 0],
  ["history", "t_array_dyn", 6, 0],
  ["info", "t_struct", 7, 0],
  ["status", "t_enum", 9, 0],
  ["token", "t_contract", 10, 0],
  ["hugeTitle", "t_string_storage", 11, 0],
  ["rawName", "t_string_storage", 12, 0],
]

/** A solc storage layout, as Sourcify gives it, of the variables above. */
export const VAULT_LAYOUT = {
  storage: VARIABLES.map(([label, type, slot, offset]) => ({
    astId: slot,
    contract: "Vault.sol:Vault",
    label,
    offset,
    slot: String(slot),
    type,
  })),
  types: TYPES,
}

/** `bytes` as whole words, each as 64 hex digits. */
function wordsOf(bytes: Uint8Array): string[] {
  const hex = bytesToHex(bytes)
  return Array.from({ length: Math.ceil(hex.length / 64) }, (_, index) =>
    hex.slice(index * 64, (index + 1) * 64).padEnd(64, "0"),
  )
}

/** Stores `bytes` as the string or bytes value of `slot` does: in the slot up to 31 bytes, else its data at keccak256(slot). */
export function setBytesValue(fake: FakeEvmChain, address: string, slot: bigint, bytes: Uint8Array): void {
  if (bytes.length <= 31) {
    const last = (bytes.length * 2).toString(16).padStart(2, "0")
    fake.setStorage(address, slot, `0x${bytesToHex(bytes).padEnd(62, "0")}${last}`)
    return
  }
  fake.setStorage(address, slot, BigInt(bytes.length) * 2n + 1n)
  const base = BigInt(`0x${bytesToHex(keccak_256(hexToBytes(word(slot))))}`)
  wordsOf(bytes).forEach((held, index) => fake.setStorage(address, base + BigInt(index), `0x${held}`))
}

/** Fills the storage of `VAULT_LAYOUT` at `address`. */
export function fillVault(fake: FakeEvmChain, address: string, owner: string, token: string): void {
  const packed = BigInt(owner) | (1n << 160n) | (7n << 168n) | (0xfffen << 176n) | (0xdeadbeefn << 192n)
  const text = new TextEncoder()
  fake.setStorage(address, 0n, packed)
  fake.setStorage(address, 1n, 1234n)
  setBytesValue(fake, address, 2n, text.encode("Hello"))
  setBytesValue(fake, address, 3n, text.encode("a".repeat(100)))
  setBytesValue(fake, address, 4n, hexToBytes("deadbeef"))
  fake.setStorage(address, 5n, 99n)
  fake.setStorage(address, 6n, 3n)
  fake.setStorage(address, 7n, 5n)
  fake.setStorage(address, 9n, 2n)
  fake.setStorage(address, 10n, BigInt(token))
  setBytesValue(fake, address, 11n, text.encode("b".repeat(2000)))
  setBytesValue(fake, address, 12n, hexToBytes("ff"))
}
