import { z } from "zod"
import { lookupSchema, proxySchema } from "./read.decode.schema"

/** The token standards an address is checked for. */
export const ADDRESS_STANDARDS = ["erc20", "erc721", "erc1155"] as const

const standardSchema = z.object({
  standard: z.enum(ADDRESS_STANDARDS),
  evidence: z.array(z.string()).describe("What the contract answered that says so."),
})

const primarySchema = z.object({
  name: z.string().nullable().describe("The primary name, as the resolver gave it (data); null when there is none."),
  status: z
    .enum(["read", "not_read"])
    .describe("not_read is no answer: the lookup could not be made, and `reason` says why."),
  reason: z.string().optional().describe("Why there is no name, or why it was not read."),
})

/** The `address` result of `web3_evm_read`. */
export const addressSchema = z.object({
  chain: z.string().describe("The chain's key."),
  address: z.string().describe("The address, in checksum case."),
  ens: z
    .object({
      chain: z.string().describe("The chain ENS was read on, always at its latest block, whatever `block` was."),
      resolved_from: z
        .string()
        .nullable()
        .describe("The name `address` was given as (normalized); null for an address."),
      primary: primarySchema.describe(
        "The address's primary name on ENS for this chain, which ENS checks resolves back.",
      ),
    })
    .describe("What ENS says of the address."),
  block: z.object({ number: z.string(), hash: z.string() }).describe("The one block every state value was read at."),
  balance: z.string().describe("The native balance, as a decimal string with its symbol."),
  nonce: z.string().describe("The number of transactions the address has sent."),
  ...proxySchema.shape,
  standards: z
    .array(standardSchema)
    .nullable()
    .describe(
      "A contract's token standards, with the evidence: ERC-165 for ERC-721 and ERC-1155, and ERC-20 when decimals(), totalSupply() and balanceOf(address(0)) all answer. Empty for a contract that shows none; null for an address that is no contract.",
    ),
  verified: lookupSchema
    .nullable()
    .describe(
      "What the verified sources said of the contract; null for an address that is no contract (a delegated account's delegate is not looked up).",
    ),
  explorer: z.string().describe("The address's page on the chain's block explorer."),
})
