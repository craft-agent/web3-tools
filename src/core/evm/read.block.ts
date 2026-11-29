import type { z } from "zod"
import { evmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import { isoTime } from "../time"
import type { ToolContext } from "../tool"
import { addressOrNull } from "./abi.sources.types"
import { fetchBlock, fetchBlockByHash, isBlockHash, type BlockArg } from "./block"
import { BLOCK_NOT_READ, type blockSchema } from "./read.block.schema"
import { transactionStats } from "./read.block.stats"
import { gweiText, nativeText } from "./read.format"
import { LATEST_BLOCK, optionalQuantity, parseQuantity } from "./reads"

/** What `block` takes: the chain's key, and the block by number, tag or hash (the latest by default). */
export type BlockMethodArgs = { chain?: string; block?: BlockArg | string }

type BlockResult = z.output<typeof blockSchema>

/** The percentage of a block's gas limit that is used is given to one decimal, in tenths of a percent. */
const TENTHS = 1000n

/** `block` as a number or a tag; a block hash goes with the `block` method alone, and `method` is `invalid_argument` with one. */
export function plainBlock(block: BlockArg | string | undefined, method: string): BlockArg | undefined {
  if (typeof block === "string" && isBlockHash(block)) {
    throw new ToolError(
      "invalid_argument",
      `Method "${method}" takes \`block\` as a number, "latest", "safe" or "finalized"; a block hash goes with method "block" only.`,
    )
  }
  return block as BlockArg | undefined
}

function notABlock(client: JsonRpcClient): ToolError {
  return new ToolError(
    "upstream_error",
    `${client.name} answered the block request with something that is not a block.`,
  )
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && isBlockHash(value)
}

/** The gas used as a percentage of the limit, to one decimal, rounded half up; `null` for a limit of 0. */
function usedPercent(used: bigint, limit: bigint): number | null {
  if (limit === 0n) return null
  return Number((2n * used * TENTHS + limit) / (2n * limit)) / 10
}

/**
 * One block with its transactions: its header's figures, its transactions by type, its contract creations and the
 * addresses most are sent to, from a single `eth_getBlockByNumber` (or `eth_getBlockByHash`) request. No receipts
 * are read, so the fees beyond the base fee and the transactions that failed are not known (`not_read` says so).
 * `block` is a number, `latest`, `safe` or `finalized` (default `latest`) or a block hash. A block the chain has not
 * reached or does not have is `not_found`.
 */
export async function readBlock(args: BlockMethodArgs, ctx: ToolContext, deps: RpcDeps): Promise<BlockResult> {
  if (args.chain === undefined) throw new ToolError("invalid_argument", 'Method "block" needs `chain`.')
  const chain = evmChain(args.chain)
  const client = evmClient(chain, { ...deps, signal: ctx.signal })
  const at = args.block ?? LATEST_BLOCK
  const raw =
    typeof at === "string" && isBlockHash(at)
      ? await fetchBlockByHash(client, at.toLowerCase(), true)
      : await fetchBlock(client, at as BlockArg, true)
  if (!isPlainObject(raw) || !Array.isArray(raw.transactions) || !isHash(raw.hash) || !isHash(raw.parentHash)) {
    throw notABlock(client)
  }
  const stats = transactionStats(raw.transactions)
  const number = parseQuantity(client, raw.number, "the block's number")
  const timestamp = Number(parseQuantity(client, raw.timestamp, "the block's timestamp"))
  if (!stats || !Number.isSafeInteger(timestamp) || (typeof at === "number" && number !== BigInt(at))) {
    throw notABlock(client)
  }
  const gasUsed = parseQuantity(client, raw.gasUsed, "the block's gasUsed")
  const gasLimit = parseQuantity(client, raw.gasLimit, "the block's gasLimit")
  const baseFee = optionalQuantity(client, raw.baseFeePerGas, "the block's baseFeePerGas")
  const blobGasUsed = optionalQuantity(client, raw.blobGasUsed, "the block's blobGasUsed")
  const excessBlobGas = optionalQuantity(client, raw.excessBlobGas, "the block's excessBlobGas")
  return {
    chain: chain.key,
    number: String(number),
    hash: raw.hash.toLowerCase(),
    parent_hash: raw.parentHash.toLowerCase(),
    time: isoTime(timestamp),
    timestamp,
    fee_recipient: addressOrNull(raw.miner),
    gas_used: String(gasUsed),
    gas_limit: String(gasLimit),
    gas_used_pct: usedPercent(gasUsed, gasLimit),
    base_fee: baseFee === null ? null : { wei: String(baseFee), gwei: gweiText(baseFee) },
    burned: baseFee === null ? null : nativeText(chain, baseFee * gasUsed),
    blob_gas_used: blobGasUsed === null ? null : String(blobGasUsed),
    excess_blob_gas: excessBlobGas === null ? null : String(excessBlobGas),
    withdrawals: Array.isArray(raw.withdrawals) ? raw.withdrawals.length : null,
    transactions: raw.transactions.length,
    by_type: stats.byType,
    contract_creations: stats.creations,
    most_called: stats.mostCalled,
    explorer: `${chain.explorer}/block/${number}`,
    not_read: [...BLOCK_NOT_READ],
  }
}
