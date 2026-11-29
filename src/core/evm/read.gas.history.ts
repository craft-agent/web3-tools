import { ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import { quantityHex } from "./abi"
import { isUnsupported, parseQuantity } from "./reads"

/** How many blocks of fee history are read. */
const HISTORY_BLOCKS = 20n

/** The percentiles of each block's tips that are read, low to high. */
const PERCENTILES = [10, 50, 90]

/** The fees of the last blocks as `eth_feeHistory` gives them. */
export type FeeHistory = {
  /** The newest block the history covers. */
  block: bigint
  /** The base fee of the block after `block`, which the node works out. */
  nextBaseFee: bigint
  /** The median of each percentile's column of the blocks' rewards: low, medium and high; `null` when the node gives no rewards. */
  tips: { low: bigint; medium: bigint; high: bigint } | null
}

function notHistory(client: JsonRpcClient): ToolError {
  return new ToolError(
    "upstream_error",
    `${client.name} answered eth_feeHistory with something that is not a fee history.`,
  )
}

/** The middle of `values`; of an even number, the whole-number mean of the two in the middle. */
function median(values: readonly bigint[]): bigint {
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1
    ? (sorted[middle] as bigint)
    : ((sorted[middle - 1] as bigint) + (sorted[middle] as bigint)) / 2n
}

function quantities(client: JsonRpcClient, values: unknown, what: string): bigint[] {
  if (!Array.isArray(values)) throw notHistory(client)
  return values.map((value) => parseQuantity(client, value, what))
}

function tipsOf(client: JsonRpcClient, reward: unknown, blocks: number): FeeHistory["tips"] {
  if (reward === undefined || reward === null) return null
  if (!Array.isArray(reward) || reward.length !== blocks) throw notHistory(client)
  const rows = reward.map((row) => quantities(client, row, "eth_feeHistory reward"))
  if (rows.some((row) => row.length !== PERCENTILES.length)) throw notHistory(client)
  const [low, medium, high] = PERCENTILES.map((_, column) => median(rows.map((row) => row[column] as bigint))) as [
    bigint,
    bigint,
    bigint,
  ]
  return { low, medium, high }
}

/**
 * The last 20 blocks' fees: `eth_feeHistory(20, "latest", [10, 50, 90])`, once. `undefined` when the node does not
 * have the method; any other failure, or an answer that is no fee history, is an error.
 */
export async function readFeeHistory(client: JsonRpcClient): Promise<FeeHistory | undefined> {
  let answer: unknown
  try {
    answer = await client.call<unknown>("eth_feeHistory", [quantityHex(HISTORY_BLOCKS), "latest", PERCENTILES])
  } catch (error) {
    if (isUnsupported(error)) return undefined
    throw error
  }
  if (!isPlainObject(answer)) throw notHistory(client)
  const baseFees = quantities(client, answer.baseFeePerGas, "eth_feeHistory baseFeePerGas")
  const blocks = baseFees.length - 1
  if (blocks < 1) throw notHistory(client)
  const oldest = parseQuantity(client, answer.oldestBlock, "eth_feeHistory oldestBlock")
  return {
    block: oldest + BigInt(blocks) - 1n,
    nextBaseFee: baseFees[blocks] as bigint,
    tips: tipsOf(client, answer.reward, blocks),
  }
}
