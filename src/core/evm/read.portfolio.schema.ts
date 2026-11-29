import { z } from "zod"
import { priceSchema } from "../prices/schema"
import { amountSchema, coverageSchema, pinnedBlockSchema } from "./read.schemas.shared"

const valueSchema = z
  .string()
  .nullable()
  .describe("The holding's value in USD at its price, to 2 decimals; null where there is no price or no decimals.")

const nativeSchema = z.object({
  symbol: z.string().describe("The chain's native coin."),
  amount: amountSchema,
  price: priceSchema,
  value_usd: valueSchema,
})

const holdingSchema = z.object({
  address: z.string().describe("The token's address, in checksum case."),
  symbol: z
    .string()
    .nullable()
    .describe("The symbol the token declares (data, chosen by its deployer); null when it declares none."),
  decimals: z.number().int().nullable().describe("The decimals the token declares; null when it declares none."),
  amount: amountSchema,
  price: priceSchema,
  value_usd: valueSchema,
})

/** The `portfolio` result of `web3_evm_read`. */
export const portfolioSchema = z.object({
  chain: z.string().describe("The chain's key."),
  address: z.string().describe("The address, in checksum case."),
  ens: z.string().nullable().describe("The normalized ENS name `address` was given as; null for an address."),
  block: pinnedBlockSchema.describe("The one block every balance was read at."),
  source: z
    .enum(["alchemy_index", "transfer_logs"])
    .describe(
      "Where the token contracts come from: Alchemy's index of what the address holds, or the ERC-20 Transfer logs to it over the last `blocks` blocks.",
    ),
  coverage: coverageSchema
    .nullable()
    .describe(
      "transfer_logs: which blocks the scan read, so a token received before them is not listed and the result says so; null for the index.",
    ),
  native: nativeSchema.describe("The native balance at the block."),
  tokens: z
    .array(holdingSchema)
    .describe(
      "Tokens with a balance, largest value first, then those without a value by address; at most 50. Without COINGECKO_DEMO_API_KEY at most three tokens are priced: those CoinGecko lists first, then the largest balances (decimals applied); the rest have a not_read price saying so (not unpriced), and no value.",
    ),
  tokens_omitted: z.number().int().describe("Tokens held beyond the 50 listed."),
  tokens_more: z.boolean().describe("More than 500 token contracts were found; only the first 500 were read."),
  zero_balances: z.number().int().describe("Token contracts found that the address holds none of, which are left out."),
  unpriced: z
    .number()
    .int()
    .describe("Tokens CoinGecko answered without a price for, often spam; their value is not in the total."),
  total_usd: z
    .string()
    .nullable()
    .describe(
      "The sum of the values of the priced holdings only, in USD to 2 decimals: unpriced tokens, and prices that could not be read, add nothing. null on a testnet.",
    ),
  not_read: z
    .array(z.string())
    .describe("What was not read: NFTs always, the index or the logs where a request failed, prices that failed."),
})
