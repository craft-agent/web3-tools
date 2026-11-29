import { z } from "zod"
import { amountSchema, coverageSchema, pinnedBlockSchema } from "./read.schemas.shared"

const spenderSchema = z.object({
  address: z.string().describe("The address that may spend or move, in checksum case."),
  verified_name: z
    .string()
    .nullable()
    .describe(
      "The contract name the verified sources give it (data, chosen by its deployer); null when it is not verified, is no contract, or its name was not looked up (see not_read).",
    ),
})

const tokenSchema = z.object({
  address: z.string().describe("The token's address, in checksum case."),
  symbol: z
    .string()
    .nullable()
    .describe("The symbol the contract declares (data); null when it declares none or was not read."),
  decimals: z
    .number()
    .int()
    .nullable()
    .describe("The decimals the token declares; null when it declares none or was not read."),
})

const tokenApprovalSchema = z.object({
  token: tokenSchema,
  spender: spenderSchema,
  amount: amountSchema.describe("What allowance(owner, spender) answers at the block."),
  unlimited: z.boolean().describe("The allowance is at least 2^255, which wallets use for 'no limit'."),
})

const operatorSchema = z.object({
  collection: tokenSchema.pick({ address: true, symbol: true }).describe("The ERC-721 or ERC-1155 collection."),
  operator: spenderSchema.describe("The address that may move every token of the collection the owner holds."),
})

const permit2Schema = z.object({
  token: tokenSchema,
  spender: spenderSchema,
  amount: amountSchema.describe("What Permit2's allowance(owner, token, spender) answers at the block."),
  unlimited: z.boolean().describe("The amount is the largest Permit2 holds, 2^160 - 1."),
  expiration: z.string().describe("When the allowance ends, in seconds since the epoch."),
  expires_at: z
    .string()
    .nullable()
    .describe("The same as an ISO 8601 time; null when it is beyond the year 9999, which is no expiry in practice."),
  nonce: z.string().describe("The allowance's nonce."),
})

/** The `allowances` result of `web3_evm_read`. */
export const allowancesSchema = z.object({
  chain: z.string().describe("The chain's key."),
  owner: z.string().describe("The owner's address, in checksum case."),
  ens: z.string().nullable().describe("The normalized ENS name `owner` was given as; null for an address."),
  block: pinnedBlockSchema.describe("The one block every current value was read at."),
  coverage: coverageSchema.describe(
    "Which blocks the scans of Approval logs read. An approval given before them, or in a range named unread, is not listed: the result is only what was found.",
  ),
  token_approvals: z.array(tokenApprovalSchema).describe("ERC-20 allowances still above 0, latest event first."),
  operators: z
    .array(operatorSchema)
    .describe("Operators of NFT collections the owner approved for all tokens, still approved."),
  permit2: z.array(permit2Schema).describe("Permit2 allowances still above 0 and not expired."),
  omitted: z.number().int().describe("Approval pairs found beyond the 100 read, the oldest ones."),
  cleared: z.number().int().describe("Pairs whose current state is 0, false or expired, which are dropped."),
  not_read: z
    .array(z.string())
    .describe(
      "What was not read: nft_single_approvals always, a scan that failed, Permit2 where it holds no code, names and symbols beyond their caps, pairs whose state could not be read.",
    ),
})
