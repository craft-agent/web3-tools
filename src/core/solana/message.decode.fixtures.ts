import { concatBytes } from "@noble/hashes/utils.js"
import { base58 } from "@scure/base"
import { SOLANA_ADDRESS_BYTES } from "./address"
import { compactU16, SIGNATURE_BYTES } from "./message"
import type { MessageConfig, MessageHeader, MessageInstruction, TableLookup } from "./message.decode"
import { VERSION_ONE_BYTE } from "./message.decode.v1"

/** What a test builds a message from: the parts as `decodeMessage` returns them. */
export type MessageParts = {
  /** `"0"` for a v0 message, which starts with its version byte and ends with its lookups. */
  version?: "legacy" | "0"
  header: MessageHeader
  staticKeys: readonly string[]
  recentBlockhash: string
  instructions: readonly MessageInstruction[]
  lookups?: readonly TableLookup[]
}

function counted(bytes: Uint8Array): Uint8Array {
  return concatBytes(compactU16(bytes.length), bytes)
}

function lookupBytes({ table, writableIndexes, readonlyIndexes }: TableLookup): Uint8Array {
  return concatBytes(
    base58.decode(table),
    counted(Uint8Array.from(writableIndexes)),
    counted(Uint8Array.from(readonlyIndexes)),
  )
}

/** The bytes of a message by hand, as the cluster serializes it: legacy, or v0 with `0x80` and its address lookups. */
export function messageBytes(parts: MessageParts): Uint8Array {
  const { version = "legacy", header, staticKeys, recentBlockhash, instructions, lookups = [] } = parts
  const instructionBytes = instructions.map(({ programIndex, accountIndexes, data }) =>
    concatBytes(Uint8Array.of(programIndex), counted(Uint8Array.from(accountIndexes)), counted(data)),
  )
  return concatBytes(
    version === "0" ? Uint8Array.of(0x80) : new Uint8Array(),
    Uint8Array.of(header.requiredSignatures, header.readonlySigned, header.readonlyUnsigned),
    compactU16(staticKeys.length),
    ...staticKeys.map((key) => base58.decode(key)),
    base58.decode(recentBlockhash),
    compactU16(instructionBytes.length),
    ...instructionBytes,
    ...(version === "0" ? [compactU16(lookups.length), ...lookups.map(lookupBytes)] : []),
  )
}

/** What a test builds a version 1 message from: the parts as `decodeVersionOne` returns them. */
export type VersionOneParts = {
  header: MessageHeader
  staticKeys: readonly string[]
  recentBlockhash: string
  instructions: readonly MessageInstruction[]
  /** The fields the message sets; a field left out or `null` is unset. */
  config?: Partial<MessageConfig>
  /** The configuration mask to write instead of the one `config` gives, for a mask no message should have. */
  mask?: number
  /** The signatures to append, as a transaction has them; none for a bare message. */
  signatures?: readonly Uint8Array[]
}

const WORD_MASK = 0xffff_ffffn

function littleEndian(value: number, bytes: number): Uint8Array {
  return Uint8Array.from({ length: bytes }, (_, index) => Math.floor(value / 2 ** (8 * index)) % 256)
}

/** The configuration mask and the words of the fields `config` sets, lowest bit first. */
function configWords({ priorityFee, unitLimit, loadedAccountsDataBytes, heapBytes }: Partial<MessageConfig>) {
  const words: Uint8Array[] = []
  let mask = 0
  if (priorityFee != null) {
    mask |= 0b11
    words.push(littleEndian(Number(priorityFee & WORD_MASK), 4), littleEndian(Number(priorityFee >> 32n), 4))
  }
  const fields = [unitLimit, loadedAccountsDataBytes, heapBytes]
  fields.forEach((value, index) => {
    if (value == null) return
    mask |= 1 << (index + 2)
    words.push(littleEndian(value, 4))
  })
  return { mask, words }
}

/** The bytes of a version 1 message by hand, as SIMD-0385 lays them out, with `signatures` after them if given. */
export function versionOneBytes(parts: VersionOneParts): Uint8Array {
  const { header, staticKeys, recentBlockhash, instructions, config = {}, signatures = [] } = parts
  const { mask, words } = configWords(config)
  return concatBytes(
    Uint8Array.of(VERSION_ONE_BYTE, header.requiredSignatures, header.readonlySigned, header.readonlyUnsigned),
    littleEndian(parts.mask ?? mask, 4),
    base58.decode(recentBlockhash),
    Uint8Array.of(instructions.length, staticKeys.length),
    ...staticKeys.map((key) => base58.decode(key)),
    ...words,
    ...instructions.map(({ programIndex, accountIndexes, data }) =>
      concatBytes(Uint8Array.of(programIndex, accountIndexes.length), littleEndian(data.length, 2)),
    ),
    ...instructions.map(({ accountIndexes, data }) => concatBytes(Uint8Array.from(accountIndexes), data)),
    ...signatures,
  )
}

/** A signature of 64 bytes of `fill`: 0 is an unsigned slot. */
export function signatureOf(fill: number): Uint8Array {
  return new Uint8Array(SIGNATURE_BYTES).fill(fill)
}

/** The bytes of a transaction: the count of `signatures`, then each, then `message`. */
export function transactionBytes(signatures: readonly Uint8Array[], message: Uint8Array): Uint8Array {
  return concatBytes(compactU16(signatures.length), ...signatures, message)
}

/** A blockhash-shaped address: 32 bytes of `fill`. */
export function hashOf(fill: number): string {
  return base58.encode(new Uint8Array(SOLANA_ADDRESS_BYTES).fill(fill))
}
