import { z } from "zod"
import { ToolError } from "../errors"
import { RpcRefusal, type JsonRpcClient } from "../rpc/client"
import { HELIUS_KEY_VARIABLE } from "../rpc/providers"
import { COMMITMENT, MAX_TRANSACTION_VERSION, readAnswer, wholeNumber } from "./reads"

/**
 * The JSON-RPC codes a node answers `getBlock` with for a slot it holds no block of: one its ledger cleaned up, and
 * those for a slot that was skipped, is missing or is not available (not produced yet, or not at this commitment).
 */
const BLOCK_CODES = { cleanedUp: -32001, absent: [-32004, -32007, -32009] } as const

const CLEANED_UP_MESSAGE = /cleaned up/i
const ABSENT_MESSAGE = /was skipped|not available/i

/** What a transport says of a reply over its byte cap (`answered with more than 16 MiB`). */
const TOO_LARGE_MESSAGE = /answered with more than/i

/** `getBlock`'s config: every transaction in full, as JSON, with the rewards, versioned transactions included. */
const BLOCK_CONFIG = {
  encoding: "json",
  transactionDetails: "full",
  rewards: true,
  maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
  ...COMMITMENT,
} as const

const blockTransactionSchema = z.object({
  transaction: z.object({
    signatures: z.array(z.string()),
    message: z.object({
      accountKeys: z.array(z.string()),
      instructions: z.array(z.object({ programIdIndex: wholeNumber })),
    }),
  }),
  meta: z.object({ err: z.unknown().nullish(), fee: wholeNumber, computeUnitsConsumed: wholeNumber.optional() }),
})

const rewardSchema = z.object({
  pubkey: z.string(),
  lamports: z.number().int(),
  rewardType: z.string().nullish(),
})

const blockSchema = z.object({
  blockhash: z.string(),
  previousBlockhash: z.string(),
  parentSlot: wholeNumber,
  blockHeight: wholeNumber.nullish(),
  blockTime: wholeNumber.nullish(),
  transactions: z.array(blockTransactionSchema),
  rewards: z.array(rewardSchema).nullish(),
})

/** What `getBlock` answers, of the parts a read of a block uses. */
export type RawBlock = z.output<typeof blockSchema>

/** One transaction of a block, with the parts a read of a block uses. */
export type RawBlockTransaction = RawBlock["transactions"][number]

function noBlock(client: JsonRpcClient, slot: number): ToolError {
  return new ToolError(
    "not_found",
    `${client.name} has no block at slot ${slot}: the slot was skipped, is missing, or has not been produced yet.`,
    { details: { slot: String(slot) } },
  )
}

function noHistory(client: JsonRpcClient, slot: number): ToolError {
  return new ToolError(
    "upstream_error",
    `${client.name} keeps no block for slot ${slot}: its ledger has cleaned it up; a provider with history (${HELIUS_KEY_VARIABLE}) reads it.`,
    { details: { reason: "no_history", slot: String(slot) } },
  )
}

function tooLarge(slot: number, error: ToolError): ToolError {
  return new ToolError("upstream_error", `The block at slot ${slot} is too large to read in full: ${error.message}`, {
    details: { reason: "too_large", slot: String(slot) },
    cause: error,
  })
}

function isAbsent(error: RpcRefusal): boolean {
  const { code, message } = error.rpc
  return BLOCK_CODES.absent.some((absent) => absent === code) || ABSENT_MESSAGE.test(message)
}

function isCleanedUp(error: RpcRefusal): boolean {
  const { code, message } = error.rpc
  return code === BLOCK_CODES.cleanedUp || CLEANED_UP_MESSAGE.test(message)
}

/** The error a failed `getBlock` of `slot` is told as, or `undefined` when it is some other failure. */
function blockFailure(client: JsonRpcClient, slot: number, error: unknown): ToolError | undefined {
  if (error instanceof RpcRefusal) {
    if (isCleanedUp(error)) return noHistory(client, slot)
    return isAbsent(error) ? noBlock(client, slot) : undefined
  }
  return error instanceof ToolError && TOO_LARGE_MESSAGE.test(error.message) ? tooLarge(slot, error) : undefined
}

/** The slot the cluster has confirmed most recently. */
export function latestSlot(client: JsonRpcClient): Promise<number> {
  return readAnswer(client, "getSlot", [COMMITMENT], wholeNumber, "a slot")
}

/**
 * The block at `slot` with every transaction and the rewards, as one `getBlock` at `confirmed`. A slot that was skipped
 * or is missing or not available is `not_found`; one the node's ledger cleaned up is `upstream_error` with
 * `details.reason` `no_history`; a block over the transport's byte cap is `upstream_error` with `details.reason`
 * `too_large`.
 */
export async function fetchBlock(client: JsonRpcClient, slot: number): Promise<RawBlock> {
  try {
    const block = await readAnswer(client, "getBlock", [slot, BLOCK_CONFIG], blockSchema.nullable(), "a block")
    if (block === null) throw noBlock(client, slot)
    return block
  } catch (error) {
    throw blockFailure(client, slot, error) ?? error
  }
}
