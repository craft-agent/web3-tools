import { z } from "zod"
import { priceSchema } from "../prices/schema"
import { amountSchema, labelSchema, slotSummarySchema } from "./read.schemas.shared"

/** The most token holdings a portfolio lists. */
export const MAX_TOKENS = 50

/** The most NFTs a portfolio lists. */
export const MAX_NFTS = 100

const valueSchema = z
  .string()
  .nullable()
  .describe("The holding's value in USD at its price, to 2 decimals; null where there is no price.")

const nativeSchema = z.object({
  amount: amountSchema.describe("The SOL balance at the slot, in lamports and in SOL."),
  price: priceSchema,
  value_usd: valueSchema,
})

const holdingSchema = z.object({
  mint: z.string().describe("The token mint's address."),
  label: labelSchema,
  decimals: z.number().int().describe("The decimals of the mint, as its token accounts show them."),
  accounts: z.number().int().describe("How many token accounts of the owner hold the mint."),
  amount: amountSchema.describe("The owner's total over those accounts."),
  price: priceSchema,
  value_usd: valueSchema,
})

const nftSchema = z.object({
  id: z.string().describe("The NFT's mint, or the asset id Helius gives a compressed NFT or a Core asset."),
  interface: z
    .string()
    .nullable()
    .describe(
      "Helius's interface of the asset (V1_NFT, ProgrammableNFT, MplCoreAsset, ...); null from token accounts.",
    ),
  name: z.string().nullable().describe("The name its metadata declares (data, up to 200 characters); null when none."),
  collection: z
    .string()
    .nullable()
    .describe("The address of the verified collection it belongs to; null when none or unverified."),
  compressed: z.boolean().describe("Whether it is a compressed NFT, which has no mint."),
})

/** The `portfolio` result of `web3_solana_read`. */
export const portfolioSchema = z.object({
  chain: z.string().describe("The cluster's key."),
  owner: z.string().describe("The owner's address."),
  slot: slotSummarySchema.describe("The slot of the SOL balance and the token accounts: the read's own."),
  native: nativeSchema.describe("The SOL balance."),
  tokens: z
    .array(holdingSchema)
    .describe(
      `Tokens with a balance, summed over the owner's token accounts, largest value first, then those without a value by mint; at most ${MAX_TOKENS}. An NFT (0 decimals, a supply of 1) is under nfts, not here; the mints beyond the first 200 are listed without a label and cannot be told from NFTs.`,
    ),
  tokens_omitted: z.number().int().describe(`Tokens held beyond the ${MAX_TOKENS} listed.`),
  zero_balances: z
    .number()
    .int()
    .describe("Mints the owner has token accounts for but holds none of, which are left out."),
  unpriced: z
    .number()
    .int()
    .describe(
      "Tokens whose price sources (CoinGecko, then Jupiter) answered without a price, often spam; their value is not in the total.",
    ),
  total_usd: z
    .string()
    .nullable()
    .describe(
      "The sum of the values of the priced holdings, SOL and every token (the omitted included), in USD to 2 decimals: unpriced tokens, and prices that could not be read, add nothing. null on a devnet.",
    ),
  nfts: z.array(nftSchema).describe(`NFTs the owner holds, at most ${MAX_NFTS}.`),
  nfts_omitted: z.number().int().describe(`NFTs held beyond the ${MAX_NFTS} listed.`),
  nfts_more: z.boolean().describe("Helius's list was longer than the 3000 assets read."),
  nfts_source: z
    .object({
      name: z
        .enum(["helius_das", "token_accounts"])
        .describe(
          "helius_das: Helius's asset index, which also lists compressed NFTs and Core assets; token_accounts: the NFT-shaped token accounts of the owner.",
        ),
      last_indexed_slot: z
        .string()
        .nullable()
        .describe(
          "helius_das: the slot up to which Helius's index is complete, which is the index's own and not the slot of the balances; else null.",
        ),
    })
    .describe("Where the NFTs come from."),
  not_read: z.array(z.string()).describe("What was not read, and why: a failed lookup is never an answer."),
})

/** The `portfolio` result as a value. */
export type PortfolioResult = z.output<typeof portfolioSchema>
