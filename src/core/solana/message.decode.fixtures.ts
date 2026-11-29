import { concatBytes } from "@noble/hashes/utils.js"
import { base58 } from "@scure/base"
import { SOLANA_ADDRESS_BYTES } from "./address"
import { compactU16, SIGNATURE_BYTES } from "./message"
import type { MessageHeader, MessageInstruction, TableLookup } from "./message.decode"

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
