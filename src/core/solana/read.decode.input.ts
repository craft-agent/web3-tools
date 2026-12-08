import { hexToBytes } from "@noble/hashes/utils.js"
import { base58, base64 } from "@scure/base"
import { z } from "zod"
import { ToolError } from "../errors"
import { parseSolanaAddress } from "./address"
import { base58Bytes } from "./base58"
import { MAX_TRANSACTION_BYTES } from "./message"
import type { DecodedTransaction } from "./message.decode"
import { decodeSerialized } from "./message.decode.serialized"
import { MAX_VERSION_ONE_BYTES } from "./message.decode.v1"

/** What `decode` takes: every field is optional until the method needs it. */
export type DecodeArgs = {
  chain?: string
  transaction?: string
  data?: string
  program?: string
  accounts?: string[]
}

/** The most addresses `accounts` takes. */
const MAX_INSTRUCTION_ACCOUNTS = 255

/** The fields of `decode`'s input, which `web3_solana_read` adds to its own (`chain` is shared). */
export const decodeInput = {
  transaction: z
    .string()
    .optional()
    .describe(
      "decode only: a serialized transaction (signed or not) or a bare message, as base64 or base58, at most 1232 bytes, or 4096 for a version 1 one. Its signatures are never returned, only whether each is present.",
    ),
  data: z
    .string()
    .optional()
    .describe(
      "decode only: the data of one instruction, as base58 (as Solana tools show it) or 0x hex; needs `program`, and `accounts` for their roles.",
    ),
  program: z.string().optional().describe("decode only, with `data`: the program the instruction is for, an address."),
  accounts: z
    .array(z.string())
    .max(MAX_INSTRUCTION_ACCOUNTS)
    .optional()
    .describe(
      "decode, with `data`: the instruction's accounts in order, as addresses; their roles are named. fees: up to 128 addresses a transaction would write, to scope the priority fees to.",
    ),
}

/** What `decode` was asked to decode. */
export type DecodeSubject =
  | { kind: "transaction"; decoded: DecodedTransaction }
  | { kind: "instruction"; program: string; accounts: string[]; data: Uint8Array }

/** The most characters of base64 or base58 text a version 1 transaction of 4096 bytes comes to, with room to spare. */
const MAX_TRANSACTION_CHARS = 5700

/** The most characters of base58 or `0x` hex text the data of one instruction comes to. */
const MAX_DATA_CHARS = 2 * MAX_TRANSACTION_BYTES + 2

const HEX_PREFIX = /^0x/i

function refuse(problem: string): ToolError {
  return new ToolError("invalid_argument", `Method "decode" ${problem}`)
}

function attempt<T>(work: () => T): T | undefined {
  try {
    return work()
  } catch {
    return undefined
  }
}

/** The transaction or message `text` holds, as base64 or as base58: the form that decodes is the one taken. */
function transactionOf(text: string): DecodedTransaction {
  const candidates = [attempt(() => base64.decode(text)), attempt(() => base58Bytes(text))].filter(
    (bytes) => bytes !== undefined,
  )
  if (candidates.length === 0) throw refuse("takes `transaction` as base64 or base58 text.")
  let first: ToolError | undefined
  for (const bytes of candidates) {
    try {
      return decodeSerialized(bytes)
    } catch (error) {
      if (!(error instanceof ToolError)) throw error
      first ??= error
    }
  }
  throw new ToolError("invalid_argument", `Method "decode" could not read \`transaction\`: ${first?.message}`)
}

function dataOf(text: string): Uint8Array {
  if (text.length > MAX_DATA_CHARS) throw refuse(`takes at most ${MAX_TRANSACTION_BYTES} bytes of \`data\`.`)
  const bytes = HEX_PREFIX.test(text) ? attempt(() => hexToBytes(text.slice(2))) : attempt(() => base58.decode(text))
  if (bytes === undefined) throw refuse("takes `data` as base58 text or 0x and whole bytes of hex digits.")
  if (bytes.length > MAX_TRANSACTION_BYTES) throw refuse(`takes at most ${MAX_TRANSACTION_BYTES} bytes of \`data\`.`)
  return bytes
}

/**
 * What `args` ask to decode: either `transaction`, or `data` with its `program` and optionally the instruction's
 * `accounts`. Both, neither, a `program` or `accounts` without `data`, `data` without `program` and text that is no
 * transaction or no instruction data are `invalid_argument`.
 */
export function subjectOf(args: DecodeArgs): DecodeSubject {
  const { transaction, data, program, accounts } = args
  if ((transaction === undefined) === (data === undefined)) throw refuse("needs one of `transaction` and `data`.")
  if (transaction !== undefined) {
    if (program !== undefined || accounts !== undefined)
      throw refuse("takes `program` and `accounts` only with `data`.")
    const text = transaction.trim()
    if (text.length === 0) throw refuse("needs a `transaction` that is not empty.")
    if (text.length > MAX_TRANSACTION_CHARS) {
      throw refuse(`takes \`transaction\` of at most ${MAX_VERSION_ONE_BYTES} bytes: it is not a transaction.`)
    }
    return { kind: "transaction", decoded: transactionOf(text) }
  }
  if (program === undefined) throw refuse("needs `program` with `data`.")
  return {
    kind: "instruction",
    program: parseSolanaAddress(program, "program"),
    accounts: (accounts ?? []).map((address, index) => parseSolanaAddress(address, `accounts[${index}]`)),
    data: dataOf((data as string).trim()),
  }
}
