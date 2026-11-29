import { z } from "zod"

/** What `gas` leaves unread, by name. */
export const GAS_NOT_READ = ["priority_fees", "l1_data", "operator"] as const

const costSchema = z.object({
  basis: z.string().describe("What the gas figure assumes."),
  gas: z.string().describe("The gas the transfer uses."),
  execution: z.string().describe("The gas times the price per gas, in the native coin with its symbol."),
  l1_data: z
    .string()
    .nullable()
    .describe("The L1 data fee, in the native coin with its symbol (0 where the chain has none); null when not read."),
  operator: z
    .string()
    .nullable()
    .describe("The operator fee, in the native coin with its symbol (0 where the chain has none); null when not read."),
  total: z.string().nullable().describe("Execution, L1 data and operator fees together; null when a part is not read."),
})

/** The `gas` result of `web3_evm_read`. */
export const gasSchema = z.object({
  chain: z.string().describe("The chain's key."),
  block: z
    .string()
    .nullable()
    .describe("The newest block the fee history covers; null when the node has no fee history."),
  next_base_fee_gwei: z
    .string()
    .nullable()
    .describe("The base fee per gas of the next block, in gwei, which the fee history gives; null without it."),
  priority_fee_gwei: z
    .object({ low: z.string(), medium: z.string(), high: z.string() })
    .nullable()
    .describe(
      "The tip per gas at the 10th, 50th and 90th percentile of each block's transactions, in gwei: the median over the last 20 blocks. Null without a fee history.",
    ),
  gas_price_gwei: z
    .string()
    .describe("What the node's eth_gasPrice answers, in gwei, a request apart from the history."),
  costs: z
    .object({ native_transfer: costSchema, token_transfer: costSchema })
    .describe(
      "What a transfer costs at the next base fee and the median tip (at the node's gas price without a history), the L1 data and operator fees priced as for a send.",
    ),
  not_read: z
    .array(z.enum(GAS_NOT_READ))
    .describe("What could not be read: priority_fees (no fee history), l1_data and operator (the oracle failed)."),
})
