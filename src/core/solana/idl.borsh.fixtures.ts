import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import { base58 } from "@scure/base"

function sized(width: number, write: (view: DataView) => void): Uint8Array {
  const bytes = new Uint8Array(width)
  write(new DataView(bytes.buffer))
  return bytes
}

/** Borsh writers for tests: each gives the little-endian bytes of one value, to be joined with {@link borsh}. */
export const writeBorsh = {
  u8: (value: number) => Uint8Array.of(value),
  i8: (value: number) => sized(1, (view) => view.setInt8(0, value)),
  u16: (value: number) => sized(2, (view) => view.setUint16(0, value, true)),
  u32: (value: number) => sized(4, (view) => view.setUint32(0, value, true)),
  u64: (value: bigint) => sized(8, (view) => view.setBigUint64(0, value, true)),
  i64: (value: bigint) => sized(8, (view) => view.setBigInt64(0, value, true)),
  u128: (value: bigint) => concatBytes(writeBorsh.u64(value & (2n ** 64n - 1n)), writeBorsh.u64(value >> 64n)),
  f32: (value: number) => sized(4, (view) => view.setFloat32(0, value, true)),
  f64: (value: number) => sized(8, (view) => view.setFloat64(0, value, true)),
  bool: (value: boolean) => Uint8Array.of(value ? 1 : 0),
  string: (value: string) => concatBytes(writeBorsh.u32(utf8ToBytes(value).length), utf8ToBytes(value)),
  /** A `string` whose bytes are given as they are, for text that is not UTF-8. */
  rawString: (bytes: Uint8Array) => concatBytes(writeBorsh.u32(bytes.length), bytes),
  pubkey: (address: string) => base58.decode(address),
}

/** The bytes of several values in a row. */
export function borsh(...parts: Uint8Array[]): Uint8Array {
  return concatBytes(...parts)
}
