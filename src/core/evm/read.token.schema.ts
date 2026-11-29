import { z } from "zod"
import { priceSchema } from "../prices/schema"
import { addressSchema } from "./read.address.schema"
import { lookupSchema } from "./read.decode.schema"

/** The `token` result of `web3_evm_read`. */
export const tokenResultSchema = z.object({
  chain: z.string().describe("The chain's key."),
  token: z.string().describe("The contract's address, in checksum case."),
  ens: z.string().nullable().describe("The normalized ENS name `token` was given as; null for an address."),
  block: z.object({ number: z.string(), hash: z.string() }).describe("The one block every value was read at."),
  standards: addressSchema.shape.standards
    .unwrap()
    .describe("The token standards the contract follows, with the evidence; empty for a contract that shows none."),
  name: z
    .string()
    .nullable()
    .describe("The name the contract declares (data, chosen by its deployer); null when it declares none."),
  symbol: z.string().nullable().describe("The symbol the contract declares (data); null when it declares none."),
  decimals: z.number().int().nullable().describe("The decimals the contract declares; null when it declares none."),
  total_supply: z
    .object({
      raw: z.string().describe("The total supply in the token's smallest unit."),
      formatted: z
        .string()
        .nullable()
        .describe("The total supply with the decimals applied; null when the token declares none."),
    })
    .nullable()
    .describe(
      "What totalSupply() answered; null when the contract has none (an ERC-1155, or an ERC-721 that does not count).",
    ),
  verified: lookupSchema.describe(
    "What the verified sources said of the contract; not_read is a failed lookup, never unverified.",
  ),
  price: priceSchema.describe(
    "The token's CoinGecko price, none on a testnet; its time is the one CoinGecko gives, not the block's.",
  ),
  explorer: z.string().describe("The contract's page on the chain's block explorer."),
})
