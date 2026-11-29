import { z } from "zod"
import { blockArgSchema, HASH_PATTERN } from "./block"
import { TX_TYPE_NAMES, type TxTypeName } from "./read.format"

/** What the `block` argument takes: a block number, a tag, or (for the `block` method only) a block's hash. */
export const blockInputSchema = z.union([blockArgSchema, z.string().regex(HASH_PATTERN)])

/** What `block` reads of a block that it does not, named in the result. */
export const BLOCK_NOT_READ = ["priority_fees", "failed_transactions"] as const

const countsSchema = z.object(
  Object.fromEntries(TX_TYPE_NAMES.map((type) => [type, z.number().int()])) as Record<TxTypeName, z.ZodNumber>,
)

/** The `block` result of `web3_evm_read`. */
export const blockSchema = z.object({
  chain: z.string().describe("The chain's key."),
  number: z.string().describe("The block's number."),
  hash: z.string().describe("The block's hash."),
  parent_hash: z.string().describe("The hash of the block before it."),
  time: z.string().describe("When the block was made, as an ISO 8601 time in UTC."),
  timestamp: z.number().int().describe("The same time in seconds since the epoch."),
  fee_recipient: z.string().nullable().describe("Who the block's fees went to; null when the node names none."),
  gas_used: z.string().describe("The gas the block's transactions used."),
  gas_limit: z.string().describe("The most gas the block may use."),
  gas_used_pct: z.number().nullable().describe("The gas used as a percentage of the limit, to one decimal."),
  base_fee: z
    .object({ wei: z.string(), gwei: z.string() })
    .nullable()
    .describe("The block's base fee per gas, as decimal strings; null for a block that has none."),
  burned: z
    .string()
    .nullable()
    .describe(
      "The base fee times the gas used, in the native coin with its symbol: what EIP-1559 burns. A chain may send the base fee elsewhere instead (the OP Stack does). Null without a base fee.",
    ),
  blob_gas_used: z.string().nullable().describe("The blob gas the block's transactions used; null when it has none."),
  excess_blob_gas: z.string().nullable().describe("The block's excess blob gas; null when it has none."),
  withdrawals: z.number().int().nullable().describe("How many withdrawals the block holds; null when it has none."),
  transactions: z.number().int().describe("How many transactions the block holds."),
  by_type: countsSchema.describe(
    "Transactions by type: legacy, access_list (EIP-2930), eip1559, blob (EIP-4844), set_code (EIP-7702), other.",
  ),
  contract_creations: z.number().int().describe("How many transactions create a contract."),
  most_called: z
    .array(z.object({ address: z.string(), calls: z.number().int() }))
    .describe("Up to 5 addresses the most transactions are sent to, with how many; ties by address."),
  explorer: z.string().describe("The block's page on the chain's block explorer."),
  not_read: z
    .array(z.enum(BLOCK_NOT_READ))
    .describe("What this read does not cover: no receipts are read, so no priority fees and no failed transactions."),
})
