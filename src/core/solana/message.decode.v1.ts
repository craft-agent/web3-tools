import { ToolError } from "../errors"
import { Reader, SIGNATURE_BYTES } from "./message"
import {
  addressOf,
  checkHeader,
  type DecodedTransaction,
  type MessageConfig,
  type MessageHeader,
  type MessageInstruction,
} from "./message.decode"

/** The first byte of a version 1 message: the version prefix `0x80` with the version, 1, in its low bits. */
export const VERSION_ONE_BYTE = 0x81

/** The most bytes of a version 1 transaction, signatures included. */
export const MAX_VERSION_ONE_BYTES = 4096

/** The most signatures, and so signers, a version 1 message asks for. */
const MAX_VERSION_ONE_SIGNATURES = 12

/** The most addresses a version 1 message lists. */
const MAX_VERSION_ONE_ADDRESSES = 64

/** The most instructions a version 1 message holds. */
const MAX_VERSION_ONE_INSTRUCTIONS = 64

/** The bits of the configuration mask that set the priority fee: both or neither, for it is one u64 of two words. */
const PRIORITY_FEE_BITS = 0b11

/** The bit of the configuration mask that sets the compute unit limit. */
const UNIT_LIMIT_BIT = 1 << 2

/** The bit of the configuration mask that sets the loaded accounts data size limit. */
const LOADED_ACCOUNTS_DATA_BIT = 1 << 3

/** The bit of the configuration mask that sets the heap size. */
const HEAP_BIT = 1 << 4

/** The largest configuration mask that sets only bits this reads. */
const MAX_CONFIG_MASK = 0b11111

/** The bits in one word of the configuration, which the high word of the priority fee is shifted by. */
const WORD_BITS = 32n

/** The smallest heap size a message may set. */
const MIN_HEAP_BYTES = 32 * 1024

/** The step a heap size a message sets is a multiple of. */
const HEAP_STEP_BYTES = 1024

/** The largest heap size a message may set. */
const MAX_HEAP_BYTES = 256 * 1024

function refuse(message: string): ToolError {
  return new ToolError("invalid_argument", message)
}

/** The priority fee's u64, low word first. */
function priorityFeeOf(reader: Reader): bigint {
  const low = BigInt(reader.u32())
  const high = BigInt(reader.u32())
  return low | (high << WORD_BITS)
}

/** The configuration values `reader` holds for the set bits of `mask`, lowest bit first, with the heap size checked. */
function configOf(reader: Reader, mask: number): MessageConfig {
  const priorityFee = (mask & PRIORITY_FEE_BITS) === PRIORITY_FEE_BITS ? priorityFeeOf(reader) : null
  const unitLimit = (mask & UNIT_LIMIT_BIT) === 0 ? null : reader.u32()
  const loadedAccountsDataBytes = (mask & LOADED_ACCOUNTS_DATA_BIT) === 0 ? null : reader.u32()
  const heapBytes = (mask & HEAP_BIT) === 0 ? null : reader.u32()
  if (
    heapBytes !== null &&
    (heapBytes % HEAP_STEP_BYTES !== 0 || heapBytes < MIN_HEAP_BYTES || heapBytes > MAX_HEAP_BYTES)
  ) {
    throw refuse(
      `The message sets a heap size of ${heapBytes} bytes; it is a multiple of ${HEAP_STEP_BYTES} from ${MIN_HEAP_BYTES} to ${MAX_HEAP_BYTES}.`,
    )
  }
  return { priorityFee, unitLimit, loadedAccountsDataBytes, heapBytes }
}

/** Refuses a mask that sets a bit this does not read, or only one of the two priority fee bits. */
function checkMask(mask: number): void {
  if (mask > MAX_CONFIG_MASK) {
    throw refuse(
      `The message's configuration mask is ${mask}: it sets a bit above bit 4, so how many configuration values follow is unknown.`,
    )
  }
  const priorityBits = mask & PRIORITY_FEE_BITS
  if (priorityBits !== 0 && priorityBits !== PRIORITY_FEE_BITS) {
    throw refuse("The message's configuration mask sets only one of bits 0 and 1; the priority fee sets both.")
  }
}

/** Refuses a message with more signatures, addresses or instructions than the most, or a header that does not fit. */
function checkCounts(header: MessageHeader, addresses: number, instructions: number): void {
  if (header.requiredSignatures > MAX_VERSION_ONE_SIGNATURES) {
    throw refuse(
      `The message asks for ${header.requiredSignatures} signatures; the most is ${MAX_VERSION_ONE_SIGNATURES}.`,
    )
  }
  if (addresses > MAX_VERSION_ONE_ADDRESSES) {
    throw refuse(`The message lists ${addresses} addresses; the most is ${MAX_VERSION_ONE_ADDRESSES}.`)
  }
  if (instructions > MAX_VERSION_ONE_INSTRUCTIONS) {
    throw refuse(`The message holds ${instructions} instructions; the most is ${MAX_VERSION_ONE_INSTRUCTIONS}.`)
  }
  checkHeader(header, addresses)
}

/**
 * The version 1 transaction or bare message `bytes` hold: the message, then, for a transaction, one signature for each
 * signer and nothing else. `signed` says for each signature whether it is not all zeros (the signatures themselves are
 * never kept), and is empty for a bare message. Everything the specification forbids is `invalid_argument`, naming
 * what is wrong: more than 4096 bytes; a configuration mask with a bit above 4 or with only one of the two priority
 * fee bits; a heap size that is not a multiple of 1024 from 32768 to 262144; more than 12 signatures, 64 addresses or
 * 64 instructions; a header that does not fit its addresses; an address listed twice; an index to no address; bytes
 * that end before a field does; and bytes after the last instruction that are not exactly the signatures.
 */
export function decodeVersionOne(bytes: Uint8Array): DecodedTransaction {
  if (bytes.length > MAX_VERSION_ONE_BYTES) {
    throw refuse(
      `The input is ${bytes.length} bytes; a version 1 transaction is at most ${MAX_VERSION_ONE_BYTES}: it is not one.`,
    )
  }
  const reader = new Reader(bytes)
  if (reader.byte() !== VERSION_ONE_BYTE) throw refuse("The message is not version 1.")
  const [requiredSignatures, readonlySigned, readonlyUnsigned] = reader.take(3)
  const header = { requiredSignatures, readonlySigned, readonlyUnsigned }
  const mask = reader.u32()
  checkMask(mask)
  const recentBlockhash = addressOf(reader)
  const instructionCount = reader.byte()
  const addressCount = reader.byte()
  checkCounts(header, addressCount, instructionCount)
  const staticKeys = Array.from({ length: addressCount }, () => addressOf(reader))
  const repeated = staticKeys.find((address, index) => staticKeys.indexOf(address) !== index)
  if (repeated !== undefined) throw refuse(`The message lists the address ${repeated} twice.`)
  const config = configOf(reader, mask)
  const heads = Array.from({ length: instructionCount }, () => ({
    programIndex: reader.byte(),
    accounts: reader.byte(),
    dataBytes: reader.u16(),
  }))
  const instructions = heads.map(({ programIndex, accounts, dataBytes }, position): MessageInstruction => {
    const accountIndexes = Array.from(reader.take(accounts))
    const data = reader.take(dataBytes)
    if (programIndex >= addressCount || accountIndexes.some((index) => index >= addressCount)) {
      throw refuse(`Instruction ${position} of the message names an address it does not have.`)
    }
    return { programIndex, accountIndexes, data }
  })

  const signaturesBytes = requiredSignatures * SIGNATURE_BYTES
  const following = bytes.length - reader.position
  if (following !== 0 && following !== signaturesBytes) {
    throw refuse(
      `The message has ${following} bytes after its last instruction; its ${requiredSignatures} signatures would take ${signaturesBytes}.`,
    )
  }
  const signed = Array.from({ length: following === 0 ? 0 : requiredSignatures }, (_, index) => {
    const start = reader.position + index * SIGNATURE_BYTES
    return bytes.subarray(start, start + SIGNATURE_BYTES).some((byte) => byte !== 0)
  })
  const message = { version: "1" as const, header, staticKeys, recentBlockhash, instructions, lookups: [], config }
  return { signed, message }
}
