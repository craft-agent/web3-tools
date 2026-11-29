import { base58 } from "@scure/base"
import { ToolError } from "../errors"
import { SOLANA_ADDRESS_BYTES } from "./address"
import { decodeCompactU16, MAX_ACCOUNTS, MAX_TRANSACTION_BYTES, Reader, SIGNATURE_BYTES } from "./message"

/** The versions of a message this decodes: `legacy`, and `0` (address lookup tables). */
export type MessageVersion = "legacy" | "0"

/** The three counts that open a message and say which of its accounts sign and which are read only. */
export type MessageHeader = { requiredSignatures: number; readonlySigned: number; readonlyUnsigned: number }

/** One instruction as a message holds it: indexes into the accounts, with the program and the data. */
export type MessageInstruction = { programIndex: number; accountIndexes: number[]; data: Uint8Array }

/** The accounts a v0 message loads from one address lookup table, by index into the table. */
export type TableLookup = { table: string; writableIndexes: number[]; readonlyIndexes: number[] }

/** A message as its bytes hold it, with no address lookup resolved. */
export type DecodedMessage = {
  version: MessageVersion
  header: MessageHeader
  /** The accounts the message lists itself, the fee payer first. */
  staticKeys: string[]
  recentBlockhash: string
  instructions: MessageInstruction[]
  lookups: TableLookup[]
}

/**
 * A message and, for each signature the transaction carries, whether it is not all zeros. The signatures themselves
 * are never kept: a pasted signed transaction must not come back out.
 */
export type DecodedTransaction = { signed: boolean[]; message: DecodedMessage }

/** The byte that marks a message as versioned; the version is its low 7 bits. */
const VERSION_PREFIX = 0x80
const VERSION_MASK = 0x7f

function refuse(message: string): ToolError {
  return new ToolError("invalid_argument", message)
}

function addressOf(reader: Reader): string {
  return base58.encode(reader.take(SOLANA_ADDRESS_BYTES))
}

function checkHeader({ requiredSignatures, readonlySigned, readonlyUnsigned }: MessageHeader, keys: number): void {
  if (
    requiredSignatures < 1 ||
    requiredSignatures > keys ||
    readonlySigned >= requiredSignatures ||
    readonlyUnsigned > keys - requiredSignatures
  ) {
    throw refuse("The message header does not fit its accounts.")
  }
}

function versionOf(reader: Reader): MessageVersion {
  const first = reader.take(1)[0]
  if ((first & VERSION_PREFIX) === 0) {
    reader.position = 0
    return "legacy"
  }
  const version = first & VERSION_MASK
  if (version !== 0) throw refuse(`The message is version ${version}; only legacy and v0 messages are decoded.`)
  return "0"
}

function lookupOf(reader: Reader): TableLookup {
  const table = addressOf(reader)
  const writableIndexes = Array.from(reader.take(reader.compact()))
  const readonlyIndexes = Array.from(reader.take(reader.compact()))
  return { table, writableIndexes, readonlyIndexes }
}

/**
 * The message `bytes` hold: legacy, or v0 with its address lookups. Every index is checked against the accounts the
 * message names (loaded ones counted; a program must be one of the message's own accounts, as the runtime's
 * `sanitize` of a v0 message requires); the lookups are not resolved. A message that is cut short, has bytes after
 * its last field, a header that does not fit its accounts, an unknown version or an index to no account is
 * `invalid_argument`, naming what is wrong.
 */
export function decodeMessage(bytes: Uint8Array): DecodedMessage {
  const reader = new Reader(bytes)
  const version = versionOf(reader)
  const [requiredSignatures, readonlySigned, readonlyUnsigned] = reader.take(3)
  const header = { requiredSignatures, readonlySigned, readonlyUnsigned }
  const staticKeys = Array.from({ length: reader.compact() }, () => addressOf(reader))
  checkHeader(header, staticKeys.length)
  const recentBlockhash = addressOf(reader)
  const instructions = Array.from({ length: reader.compact() }, (): MessageInstruction => {
    const programIndex = reader.byte()
    const accountIndexes = Array.from(reader.take(reader.compact()))
    return { programIndex, accountIndexes, data: reader.take(reader.compact()) }
  })
  const lookups = version === "0" ? Array.from({ length: reader.compact() }, () => lookupOf(reader)) : []
  reader.finish()
  const loaded = lookups.reduce((sum, lookup) => sum + lookup.writableIndexes.length + lookup.readonlyIndexes.length, 0)
  const total = staticKeys.length + loaded
  if (total > MAX_ACCOUNTS) throw refuse(`The message names ${total} accounts; the most is ${MAX_ACCOUNTS}.`)
  instructions.forEach(({ programIndex, accountIndexes }, position) => {
    if (programIndex >= staticKeys.length || accountIndexes.some((index) => index >= total)) {
      throw refuse(`Instruction ${position} of the message names an account it does not have.`)
    }
  })
  return { version, header, staticKeys, recentBlockhash, instructions, lookups }
}

/**
 * The transaction `bytes` hold: a compact-u16 count of signatures, each 64 bytes, and the message, whose header must
 * ask for as many signatures as there are.
 */
export function decodeTransaction(bytes: Uint8Array): DecodedTransaction {
  const { value: count, length } = decodeCompactU16(bytes)
  const signaturesEnd = length + count * SIGNATURE_BYTES
  if (signaturesEnd > bytes.length) throw refuse("The transaction ends before its signatures do.")
  const signed = Array.from({ length: count }, (_, index) => {
    const start = length + index * SIGNATURE_BYTES
    return bytes.subarray(start, start + SIGNATURE_BYTES).some((byte) => byte !== 0)
  })
  const message = decodeMessage(bytes.subarray(signaturesEnd))
  if (message.header.requiredSignatures !== count) {
    throw refuse(
      `The transaction carries ${count} signatures, but its message asks for ${message.header.requiredSignatures}.`,
    )
  }
  return { signed, message }
}

/**
 * What `bytes` are: a serialized transaction, or else a bare message (no signatures, `signed` empty). Over 1232 bytes
 * is not a transaction, and anything that is neither is `invalid_argument` naming why each reading failed.
 */
export function decodeSerialized(bytes: Uint8Array): DecodedTransaction {
  if (bytes.length === 0) throw refuse("The input is empty: it is not a transaction.")
  if (bytes.length > MAX_TRANSACTION_BYTES) {
    throw refuse(
      `The input is ${bytes.length} bytes; a transaction is at most ${MAX_TRANSACTION_BYTES}: it is not one.`,
    )
  }
  try {
    return decodeTransaction(bytes)
  } catch (asTransaction) {
    if (!(asTransaction instanceof ToolError)) throw asTransaction
    try {
      return { signed: [], message: decodeMessage(bytes) }
    } catch (asMessage) {
      if (!(asMessage instanceof ToolError)) throw asMessage
      throw refuse(
        `The input is not a transaction (${asTransaction.message}) and not a message (${asMessage.message}).`,
      )
    }
  }
}
