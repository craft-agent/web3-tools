import { z } from "zod"
import { priceSchema } from "../prices/schema"
import { searchResultSchema } from "../prices/search"

const byChainSchema = z.object({
  chain: z.string().describe("The cluster's key."),
  token: z
    .object({
      mint: z.string().describe("The token mint's address."),
      name: z
        .string()
        .nullable()
        .describe("The name its metadata declares (data, chosen by its creator); null when none."),
      symbol: z.string().nullable().describe("The symbol its metadata declares (data); null when none."),
      decimals: z.number().int().describe("The decimals the mint declares."),
    })
    .nullable()
    .describe("The token priced, read at one slot; null for SOL."),
  price: priceSchema,
})

/** The `price` result of `web3_solana_read`: the price of SOL or a token on a cluster, or the candidates a search found. */
export const priceResultSchema = z.union([byChainSchema, searchResultSchema])

/** The `price` result as a value. */
export type PriceResult = z.output<typeof priceResultSchema>
