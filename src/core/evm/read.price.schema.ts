import { z } from "zod"
import { priceSchema } from "../prices/schema"

/** What a search's result says of the candidates. */
export const CANDIDATES_NOTE = "candidates share the symbol; none is chosen"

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

const candidateSchema = z.object({
  id: z.string().describe("CoinGecko's id for the coin."),
  name: z.string().describe("The coin's name as CoinGecko gives it (data)."),
  symbol: z.string().describe("The coin's symbol as CoinGecko gives it (data)."),
  market_cap_rank: z.number().nullable().describe("CoinGecko's market cap rank; null when it has none."),
  price: priceSchema,
  addresses: z
    .array(
      z.object({
        chain: z.string().describe("A chain's key."),
        address: z.string().describe("The coin's contract there, in checksum case."),
      }),
    )
    .describe("The coin's contracts on the chains of this package's table only."),
})

const bySearchSchema = z.object({
  query: z.string().describe("The symbol or name searched."),
  candidates: z
    .array(candidateSchema)
    .describe("At most 5 coins, those whose symbol is the query first, then by market cap rank."),
  candidates_omitted: z.number().int().describe("Coins the search found beyond those listed."),
  note: z.literal(CANDIDATES_NOTE),
  not_read: z
    .array(z.string())
    .describe("What the search could not read, such as the contracts of the candidates; never read as none."),
})

/** The `price` result of `web3_evm_read`: the price of a token on a chain, or the candidates a search found. */
export const priceResultSchema = z.union([byChainSchema, bySearchSchema])
