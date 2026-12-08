import { z } from "zod"
import { OUTCOMES } from "../ledger/rows"
import { authorizationSchema, decodingSchema, lookupSchema, revertSchema, signaturesSchema } from "./read.decode.schema"
import { TX_TYPE_NAMES } from "./read.format"
import { MAX_ABI_LOOKUPS, MAX_EVENTS, MAX_NFT_TRANSFERS } from "./read.transaction.limits"

/** Where a transaction stands on the node: landed and succeeded, landed and reverted, held without a result, or unknown to it. */
export const TRANSACTION_STATUSES = ["confirmed", "failed", "pending", "not_found"] as const

/** What `transaction` names as not read, by name. */
export const TRANSACTION_NOT_READ = [
  "internal_transfers",
  "l1_data_fee",
  "operator_fee",
  "fees",
  "call_abi",
  "event_abi",
  "token_facts",
] as const

export const ledgerPartSchema = z.object({
  row: z.string().describe("The id of the transaction's row in the ledger."),
  outcome: z.enum(OUTCOMES).describe("The row's outcome: unknown, pending, confirmed, failed or rejected."),
  kind: z.string().describe("What the row records: native, erc20, erc721, erc1155, revoke_erc20 or revoke_operator."),
  sender: z.string().describe("The sending wallet's address."),
  recipient: z.string().describe("The recipient's address, or the spender's for a revoke."),
  token: z.string().nullable().describe("The token's or the collection's address; null for the native coin."),
  amount: z
    .string()
    .describe("The amount in the token's smallest unit, as digits; how many for an NFT; 0 for a revoke."),
  nonce: z.string().nullable().describe("The nonce the transaction was signed with."),
  created_at: z.string().describe("When the row was written, as an ISO 8601 time."),
  updated_at: z.string().describe("When the row last changed, as an ISO 8601 time."),
})

const abiSchema = z.object({ contract: lookupSchema, implementation: lookupSchema.nullable() })

const holderSchema = z.object({
  address: z.string(),
  change: z
    .string()
    .describe("The change with its sign, in the token's units (its smallest unit when decimals is null)."),
})

const callSchema = z.object({
  block: z
    .string()
    .describe("The block the contract's ABI was read at: the transaction's own; the latest for a pending one."),
  abi: abiSchema
    .nullable()
    .describe(
      "What the verified sources said of `to` and its implementation; null when the ABI could not be read at that block.",
    ),
  decoding: decodingSchema.describe("The transaction's data as a call."),
  signatures: signaturesSchema,
})

const eventSchema = z.object({
  index: z.number().int().describe("The log's position in the receipt."),
  address: z.string().describe("The contract that emitted it; the system address for a chain's own log."),
  topics: z.array(z.string()),
  decoding: decodingSchema,
  signatures: signaturesSchema,
  native_transfer: z
    .literal(true)
    .optional()
    .describe(
      "Present on a chain's own log of a native coin transfer (EIP-7708): `value` is in the coin's smallest unit, and its address is the system address, no token and no contract.",
    ),
  data: z.string().optional().describe("An event nothing decoded: its data, cut at 1024 bytes."),
})

const tokenChangeSchema = z.object({
  token: z.string().describe("The token's address."),
  symbol: z
    .string()
    .nullable()
    .describe("The symbol the token declares (data, chosen by its deployer); null when not read."),
  decimals: z
    .number()
    .int()
    .nullable()
    .describe("null: the token's facts were not read, and changes are in its smallest unit."),
  basis: z
    .enum(["transfer", "deposit_withdrawal"])
    .describe(
      "transfer: from its Transfer logs; deposit_withdrawal: from the Deposit and Withdrawal logs of a token that emits no Transfer in this transaction (WETH-style), taken at their word.",
    ),
  holders: z.array(holderSchema).describe("Who gained or lost, up to 50."),
  holders_omitted: z.number().int().describe("Holders beyond the 50 listed."),
})

const nftTransferSchema = z.object({
  standard: z.enum(["erc721", "erc1155"]),
  token: z.string().describe("The collection's address."),
  token_id: z.string(),
  amount: z.string().describe("How many; 1 for an ERC-721."),
  from: z.string(),
  to: z.string(),
  operator: z.string().nullable().describe("An ERC-1155 transfer's operator; null for an ERC-721."),
})

/** The `transaction` result of `web3_evm_read`. */
export const transactionSchema = z.object({
  chain: z.string().describe("The chain's key."),
  hash: z.string().describe("The transaction's hash, in lower case."),
  status: z
    .enum(TRANSACTION_STATUSES)
    .describe(
      "confirmed: landed and succeeded; failed: landed but reverted, the fee was spent; pending: the node holds it without a result; not_found: the node knows nothing of it.",
    ),
  block: z.string().nullable().describe("The block it landed in; null unless confirmed or failed."),
  confirmations: z
    .number()
    .int()
    .nullable()
    .describe("The latest block less its block, plus 1; null unless confirmed or failed."),
  explorer: z.string().describe("The transaction's page on the chain's block explorer."),
  ledger: ledgerPartSchema
    .nullable()
    .describe("What this package's ledger holds of it, when a send or revoke of this package made it; else null."),
  type: z.enum(TX_TYPE_NAMES).optional().describe("The transaction's type. Absent when the node does not know it."),
  from: z.string().optional(),
  to: z.string().nullable().optional().describe("null when the transaction creates a contract."),
  nonce: z.string().optional(),
  value: z.string().optional().describe("The native value sent, as a decimal string with the coin's symbol."),
  position: z.number().int().nullable().optional().describe("Its index in its block; null while pending."),
  time: z.string().nullable().optional().describe("Its block's time, as an ISO 8601 time in UTC; null while pending."),
  created_contract: z.string().nullable().optional().describe("The contract it created; null for none."),
  gas: z
    .object({
      limit: z.string(),
      used: z.string().nullable().describe("null while pending."),
      price_gwei: z.string().nullable().describe("The effective price per gas, in gwei; null while pending."),
      base_fee_gwei: z.string().nullable().describe("Its block's base fee per gas, in gwei; null when it has none."),
    })
    .optional(),
  fee: z
    .object({
      total: z
        .string()
        .describe("What the sender paid for gas and the L1 data fee, in the native coin with its symbol."),
      burned: z.string().describe("The base fee times the gas used. A chain may send the base fee elsewhere instead."),
      priority: z.string().describe("The tip above the base fee times the gas used."),
      l1_data: z.string().nullable().describe("The L1 data fee the receipt gives; null where it has none."),
    })
    .nullable()
    .optional()
    .describe("The fee paid, split; null while pending, or when the receipt gives no price."),
  authorizations: z
    .array(
      authorizationSchema.extend({
        signer: z.string().nullable().describe("Who signed it; null when it does not recover."),
      }),
    )
    .optional()
    .describe("eip7702: the delegations the transaction sets."),
  call: callSchema
    .nullable()
    .optional()
    .describe("The transaction's data decoded as a call; null when it has no data or creates a contract."),
  events: z.array(eventSchema).optional().describe(`The receipt's logs, decoded, up to ${MAX_EVENTS}.`),
  events_omitted: z.number().int().optional().describe(`Logs beyond the ${MAX_EVENTS} listed.`),
  emitters: z
    .array(z.object({ address: z.string(), abi: abiSchema }))
    .optional()
    .describe(`What the verified sources said of the emitters whose ABI was looked up, at most ${MAX_ABI_LOOKUPS}.`),
  abi_lookups_omitted: z
    .number()
    .int()
    .optional()
    .describe("Emitters beyond those looked up: their logs are decoded from known and guessed names only."),
  revert: z
    .object({
      reason: revertSchema.nullable().describe("How the revert data decoded; null when the replay gave none."),
      replayed: z
        .literal(true)
        .describe("The reason comes from a replay, not from the chain's record of the transaction."),
      state_block: z
        .string()
        .describe("The block whose end state the replay ran against: the one before the transaction's."),
      note: z
        .string()
        .describe("What the replay is and is not: it ran before the block, not at the transaction's position."),
    })
    .optional()
    .describe("failed: why it reverted."),
  balance_changes: z
    .object({
      native: z.array(holderSchema).describe("The native coin: the sender's value and fee, and the recipient's value."),
      tokens: z.array(tokenChangeSchema),
      tokens_omitted: z.number().int().describe("Tokens beyond the 50 listed."),
      facts_omitted: z.number().int().describe("Tokens beyond the 15 whose symbol and decimals were read: shown raw."),
    })
    .optional()
    .describe("What the value, the fee and the token logs add up to; internal transfers are not read."),
  nft_transfers: z
    .array(nftTransferSchema)
    .optional()
    .describe(`ERC-721 and ERC-1155 transfers, up to ${MAX_NFT_TRANSFERS}.`),
  nft_transfers_omitted: z.number().int().optional(),
  not_read: z
    .array(z.enum(TRANSACTION_NOT_READ))
    .optional()
    .describe(
      "What this read did not cover: internal_transfers always (no trace is run), a fee part the chain has and the receipt lacks, an ABI or token facts the node kept no state for.",
    ),
})
