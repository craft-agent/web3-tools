import { z } from "zod"
import { priceSchema } from "../prices/schema"
import { searchResultSchema } from "../prices/search"

const tokenSchema = z.object({
  address: z.string().describe("The token's address, in checksum case."),
  symbol: z
    .string()
    .nullable()
    .describe("The symbol the token declares on-chain (data, chosen by its deployer); null when it declares none."),
  decimals: z
    .number()
    .int()
    .nullable()
    .describe("The decimals the token declares on-chain; null when it declares none."),
})

const byChainSchema = z.object({
  chain: z.string().describe("The chain's key."),
  token: tokenSchema
    .nullable()
    .describe("The token priced, read at the latest block; null for the chain's native coin."),
  price: priceSchema,
})

/** The `price` result of `web3_evm_read`: the price of a token on a chain, or the candidates a search found. */
export const priceResultSchema = z.union([byChainSchema, searchResultSchema])
