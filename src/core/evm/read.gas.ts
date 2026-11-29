import type { z } from "zod"
import { evmChain, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { quantityHex } from "./abi"
import { erc20Transfer } from "./calls"
import { BASE_FEE_HEADROOM, PLAIN_TRANSFER_GAS, priceDataFees } from "./fees"
import { readFeeHistory, type FeeHistory } from "./read.gas.history"
import { GAS_NOT_READ, type gasSchema } from "./read.gas.schema"
import { gweiText, nativeText } from "./read.format"
import { LATEST_BLOCK, parseQuantity } from "./reads"
import type { EvmTransactionRequest } from "./transaction"

/** The `gas` method's arguments: the chain's key. */
export type GasArgs = { chain?: string }

type GasResult = z.output<typeof gasSchema>

/** What a sample transfer is priced with: its gas and what the gas assumes. */
type Sample = { gas: bigint; basis: string; to: string; value: bigint; data: string }

/** The L1 data fee and operator fee of a sample: `null` for a part that could not be read. */
type DataParts = { l1: bigint | null; operator: bigint | null }

const SAMPLE_ADDRESS = "0x000000000000000000000000000000000000dead"
const SAMPLE_NONCE = 1000n
const SAMPLE_VALUE = 10n ** 16n
const SAMPLE_TOKEN_AMOUNT = 10n ** 18n

const SAMPLES = {
  native_transfer: {
    gas: PLAIN_TRANSFER_GAS,
    basis: "21,000 gas, the fixed cost of a plain transfer of the native coin",
    to: SAMPLE_ADDRESS,
    value: SAMPLE_VALUE,
    data: "0x",
  },
  token_transfer: {
    gas: 65_000n,
    basis: "65,000 gas, what an ERC-20 transfer typically uses; a token's own figure varies",
    to: SAMPLE_ADDRESS,
    value: 0n,
    data: erc20Transfer(SAMPLE_ADDRESS, SAMPLE_TOKEN_AMOUNT),
  },
} as const satisfies Record<string, Sample>

type FeeFigures = { perGas: bigint; maxFeePerGas: bigint; tip: bigint }

/** The L1 data and operator fees of the `sample` transfer, as the oracle of the chain's fee model prices them at `block`. */
async function dataPartsOf(
  client: JsonRpcClient,
  chain: EvmChain,
  sample: Sample,
  fees: FeeFigures,
  block: string,
): Promise<DataParts> {
  if (chain.fee === "linea") return { l1: null, operator: 0n }
  const request: EvmTransactionRequest = {
    chainId: chain.chainId,
    to: sample.to,
    value: sample.value,
    data: sample.data,
    nonce: SAMPLE_NONCE,
    gasLimit: sample.gas,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.tip,
  }
  try {
    const { l1Fee, operatorFee } = await priceDataFees(client, chain, request, { block })
    return { l1: l1Fee, operator: operatorFee }
  } catch (error) {
    if (error instanceof ToolError) return { l1: null, operator: null }
    throw error
  }
}

function costOf(chain: EvmChain, sample: Sample, perGas: bigint, parts: DataParts) {
  const execution = sample.gas * perGas
  const { l1, operator } = parts
  return {
    basis: sample.basis,
    gas: String(sample.gas),
    execution: nativeText(chain, execution),
    l1_data: l1 === null ? null : nativeText(chain, l1),
    operator: operator === null ? null : nativeText(chain, operator),
    total: l1 === null || operator === null ? null : nativeText(chain, execution + l1 + operator),
  }
}

function figuresOf(history: FeeHistory | undefined, gasPrice: bigint): FeeFigures {
  if (!history?.tips) return { perGas: gasPrice, maxFeePerGas: gasPrice, tip: 0n }
  const { nextBaseFee, tips } = history
  return {
    perGas: nextBaseFee + tips.medium,
    maxFeePerGas: BASE_FEE_HEADROOM * nextBaseFee + tips.medium,
    tip: tips.medium,
  }
}

/**
 * What gas costs on a chain now: the fee history of its last 20 blocks (`eth_feeHistory`) and the node's gas price
 * (`eth_gasPrice`), one request each, and the cost of a plain transfer (21,000 gas) and of a typical ERC-20 transfer
 * (65,000 gas) at the next block's base fee and the median tip, with the L1 data fee and operator fee priced as a send
 * prices them, by the chain's oracle read at the newest block of the history. A part the oracle could not give (and
 * Linea's L1 data, which only `linea_estimateGas` prices for a real sender) is `null` and named in `not_read`; a node
 * with no fee history gives its gas price alone, and `priority_fees` is `not_read`.
 */
export async function readGas(args: GasArgs, ctx: ToolContext, deps: RpcDeps): Promise<GasResult> {
  if (args.chain === undefined) throw new ToolError("invalid_argument", 'Method "gas" needs `chain`.')
  const chain = evmChain(args.chain)
  const client = evmClient(chain, { ...deps, signal: ctx.signal })
  const [history, gasPrice] = await Promise.all([
    readFeeHistory(client),
    client.call("eth_gasPrice").then((answer) => parseQuantity(client, answer, "eth_gasPrice")),
  ])
  const fees = figuresOf(history, gasPrice)
  const block = history ? quantityHex(history.block) : LATEST_BLOCK
  const [native, token] = await Promise.all(
    [SAMPLES.native_transfer, SAMPLES.token_transfer].map((sample) => dataPartsOf(client, chain, sample, fees, block)),
  )
  const parts = [native, token] as [DataParts, DataParts]
  const unread = new Set<(typeof GAS_NOT_READ)[number]>()
  if (!history?.tips) unread.add("priority_fees")
  if (parts.some(({ l1 }) => l1 === null)) unread.add("l1_data")
  if (parts.some(({ operator }) => operator === null)) unread.add("operator")
  return {
    chain: chain.key,
    block: history ? String(history.block) : null,
    next_base_fee_gwei: history ? gweiText(history.nextBaseFee) : null,
    priority_fee_gwei: history?.tips
      ? { low: gweiText(history.tips.low), medium: gweiText(history.tips.medium), high: gweiText(history.tips.high) }
      : null,
    gas_price_gwei: gweiText(gasPrice),
    costs: {
      native_transfer: costOf(chain, SAMPLES.native_transfer, fees.perGas, parts[0]),
      token_transfer: costOf(chain, SAMPLES.token_transfer, fees.perGas, parts[1]),
    },
    not_read: GAS_NOT_READ.filter((name) => unread.has(name)),
  }
}
