import { z } from "zod"
import { ToolError } from "../errors"
import { RpcRefusal, type JsonRpcClient } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import { ALCHEMY_KEY_VARIABLE } from "../rpc/providers"
import { quantityHex } from "./abi"
import { isRevert, parseQuantity } from "./reads"

const BLOCK_TAGS = ["latest", "safe", "finalized"] as const

/** The block a read is taken at: a number, or one of the tags a node serves. */
export const blockArgSchema = z
  .union([z.number().int().nonnegative(), z.enum(BLOCK_TAGS)])
  .describe('A block number, or "latest", "safe" or "finalized".')

/** The block a read is asked to be taken at. */
export type BlockArg = z.output<typeof blockArgSchema>

/** A block read once, so every value of a read comes from the same one. */
export interface PinnedBlock {
  readonly number: bigint
  /** The number as the hex quantity a node takes as a block argument. */
  readonly tag: string
  readonly hash: string
  /** Seconds since the epoch, as the block says. */
  readonly timestamp: number
}

/** A 32-byte hash (a block's, a transaction's or a log topic): `0x` and 64 hex digits. */
export const HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/
const MISSING_BLOCK_MESSAGE = /not found|unknown block|not (?:yet )?(?:mined|available)|too high|future|beyond/i
const NO_HISTORY_MESSAGE =
  /missing trie node|header not found|state histories haven't been fully indexed|historical state .*not available|pruned|archive/i

function notAYetBlock(client: JsonRpcClient, arg: BlockArg): ToolError {
  return new ToolError(
    "not_found",
    typeof arg === "number" ? `Block ${arg} is not on ${client.name} yet.` : `${client.name} has no ${arg} block yet.`,
  )
}

function notABlock(client: JsonRpcClient): ToolError {
  return new ToolError(
    "upstream_error",
    `${client.name} answered eth_getBlockByNumber with something that is not a block.`,
  )
}

function refused(client: JsonRpcClient, arg: BlockArg, error: unknown): unknown {
  if (!(error instanceof RpcRefusal)) return error
  if (typeof arg === "number") return MISSING_BLOCK_MESSAGE.test(error.rpc.message) ? notAYetBlock(client, arg) : error
  return new ToolError(
    "invalid_argument",
    `${client.name} does not serve the "${arg}" block${error.rpc.message ? `: ${error.rpc.message}` : "."}`,
  )
}

/** Whether `text` is a block hash: `0x` and 64 hex digits. */
export function isBlockHash(text: string): boolean {
  return HASH_PATTERN.test(text)
}

/**
 * The block `arg` names as the node answers it, with its transactions as objects when `full` is true. A number the
 * chain has not reached, or a block it does not have, is `not_found`; a tag the node refuses is `invalid_argument`
 * quoting its refusal.
 */
export async function fetchBlock(client: JsonRpcClient, arg: BlockArg, full = false): Promise<unknown> {
  const asked = typeof arg === "number" ? quantityHex(BigInt(arg)) : arg
  let block: unknown
  try {
    block = await client.call<unknown>("eth_getBlockByNumber", [asked, full])
  } catch (error) {
    throw refused(client, arg, error)
  }
  if (block === null) throw notAYetBlock(client, arg)
  return block
}

/** The block with the hash `hash` as the node answers it, with its transactions as objects when `full` is true; a block the node does not have is `not_found`. */
export async function fetchBlockByHash(client: JsonRpcClient, hash: string, full = false): Promise<unknown> {
  const block = await client.call<unknown>("eth_getBlockByHash", [hash, full])
  if (block === null) throw new ToolError("not_found", `Block ${hash} is not on ${client.name}.`)
  return block
}

/**
 * Reads the block `arg` names once and returns its number, hash and time, for every read of the call to use.
 * A number the chain has not reached, or a block it does not have, is `not_found`; a tag the node refuses
 * is `invalid_argument` quoting its refusal.
 */
export async function resolveBlock(client: JsonRpcClient, arg: BlockArg): Promise<PinnedBlock> {
  const block = await fetchBlock(client, arg)
  if (!isPlainObject(block) || typeof block.hash !== "string" || !HASH_PATTERN.test(block.hash)) {
    throw notABlock(client)
  }
  const number = parseQuantity(client, block.number, "the block's number")
  const timestamp = parseQuantity(client, block.timestamp, "the block's timestamp")
  if ((typeof arg === "number" && number !== BigInt(arg)) || !Number.isSafeInteger(Number(timestamp))) {
    throw notABlock(client)
  }
  return { number, tag: quantityHex(number), hash: block.hash.toLowerCase(), timestamp: Number(timestamp) }
}

const QUANTITY_BLOCK_PATTERN = /^0x[0-9a-fA-F]+$/

/** `block` as a caller reads it: a number or hex quantity in decimal, a tag as it is. */
function blockLabel(block: bigint | string): string {
  return typeof block === "string" && QUANTITY_BLOCK_PATTERN.test(block) ? BigInt(block).toString() : String(block)
}

/**
 * The error for a node saying it keeps no state for `block` (a number, a hex quantity or a tag), as
 * `upstream_error` with `details.reason` `no_history`; `undefined` for any other failure, a revert included.
 */
export function noHistory(error: unknown, label: string, block: bigint | string): ToolError | undefined {
  if (!(error instanceof RpcRefusal)) return undefined
  const keepsNoState = NO_HISTORY_MESSAGE.test(error.rpc.message)
  if (!keepsNoState || isRevert(error)) return undefined
  const shown = blockLabel(block)
  return new ToolError(
    "upstream_error",
    `${label} keeps no state for block ${shown}; a recent block, or a provider with history (${ALCHEMY_KEY_VARIABLE}), reads it.`,
    { details: { reason: "no_history", block: shown } },
  )
}

/** Runs a state read of `block`; a node that keeps no state for it fails the read as `no_history`. */
export async function atBlock<T>(
  client: JsonRpcClient,
  block: PinnedBlock | string,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read()
  } catch (error) {
    throw noHistory(error, client.name, typeof block === "string" ? block : block.number) ?? error
  }
}
