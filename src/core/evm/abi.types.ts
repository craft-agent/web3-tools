import type { JsonValue } from "../errors"

/** One parameter of an ABI item: an input, an output or an event field. A tuple carries its `components`. */
export type AbiParam = {
  name?: string
  /** `uint256`, `address[]`, `bytes32`, or `tuple`/`tuple[2]` with `components`. */
  type: string
  /** An event field that is a topic, not data. */
  indexed?: boolean
  components?: AbiParam[]
}

/** The kinds of ABI item a decode can name. */
export type AbiItemType = "function" | "event" | "error"

/** What a function promises about state. */
export type StateMutability = "pure" | "view" | "nonpayable" | "payable"

/** A function, an event or an error of a contract's ABI. */
export type AbiItem = {
  type: AbiItemType
  name: string
  inputs: AbiParam[]
  /** Functions only. */
  outputs?: AbiParam[]
  stateMutability?: StateMutability
  /** Events only: no topic holds the signature. */
  anonymous?: boolean
}

/** A contract's ABI, as far as decoding goes: its functions, events and errors. */
export type Abi = AbiItem[]

/** A part of a decoded value that was cut at `MAX_VALUE_BYTES`: where it sits and how long it was. */
export type CutPart = {
  /** Where the part sits inside the value: `[1].memo` for a tuple's second item's `memo` field. */
  path: string
  truncated_from: number
}

/** Bytes after the ABI-encoded arguments of a call: a suffix some contracts and wallets append. */
export type TrailingBytes = {
  /** The length in bytes. */
  length: number
  /** The bytes as `0x` hex, cut to `MAX_VALUE_BYTES`. */
  data: string
  /** The bytes were cut; this is their length. */
  truncated_from?: number
}

/** The arguments of a call, and the suffix after them when it has one. */
export type DecodedCall = { inputs: DecodedValue[]; trailing?: TrailingBytes }

/** A part of a decoded value that is a `string` whose bytes are not UTF-8: where it sits inside the value. */
export type InvalidPart = { path: string }

/** One decoded parameter, as JSON: integers as decimal strings, addresses checksummed, bytes as `0x` hex. */
export type DecodedValue = {
  name: string | null
  /** The canonical type (`uint256`, `(address,uint256)[]`). */
  type: string
  value: JsonValue
  /** An indexed dynamic value: only its hash is in the log, and `value` is that hash. */
  hashed?: true
  /**
   * A `string` whose bytes are not UTF-8: `true`, and `value` is its bytes as `0x` hex. For a value that holds such
   * strings inside it, the list of where they sit.
   */
  invalid_utf8?: true | InvalidPart[]
  /** The value is a `string` or `bytes` that was cut to `MAX_VALUE_BYTES`; this is its original length in bytes. */
  truncated_from?: number
  /** Parts nested inside the value that were cut. */
  truncated?: CutPart[]
}
