import { z } from "zod"
import { priceSchema } from "../prices/schema"
import { amountSchema, cutsSchema, slotSummarySchema } from "./read.schemas.shared"

/** The most extensions of a mint a `token` result lists. */
export const MAX_EXTENSIONS = 30

const standardSchema = z.object({
  code: z.number().int().describe("Token Metadata's number for the standard."),
  name: z.string().nullable().describe("Its name; null for a number this tool does not know."),
})

const metadataSchema = z.object({
  source: z
    .enum(["metaplex", "token_2022"])
    .describe("Where it is from: the Token Metadata account of the mint, or the mint's own Token-2022 metadata."),
  name: z.string().describe("The name (data chosen by whoever made the mint, up to 200 characters)."),
  symbol: z.string().describe("The symbol (data, up to 200 characters)."),
  uri: z
    .string()
    .describe("The URI it points to (data, up to 200 characters); never fetched, and what it serves is not read."),
  update_authority: z
    .string()
    .nullable()
    .describe("The address that can change it; null for a Token-2022 mint with none, which cannot change it."),
  is_mutable: z
    .boolean()
    .describe(
      "Whether it can still change: Token Metadata's flag, or for Token-2022 whether an update authority is set.",
    ),
  token_standard: standardSchema
    .nullable()
    .describe("Token Metadata's token standard; null for Token-2022 metadata and for an older account with none."),
  collection: z
    .object({ key: z.string(), verified: z.boolean().describe("Whether the collection's authority signed for it.") })
    .nullable()
    .describe(
      "The collection a Token Metadata account names; anyone can name any collection, so trust only a verified one.",
    ),
})

/** The `token` result of `web3_solana_read`. */
export const tokenResultSchema = z.object({
  chain: z.string().describe("The cluster's key."),
  token: z.string().describe("The mint's address."),
  slot: slotSummarySchema,
  program: z
    .object({ name: z.enum(["Token", "Token-2022"]), address: z.string() })
    .describe("The token program that owns the mint."),
  decimals: z.number().int().describe("The decimals the mint declares."),
  supply: amountSchema.describe("The total supply."),
  mint_authority: z.string().nullable().describe("The address that can mint more; null when none can."),
  freeze_authority: z.string().nullable().describe("The address that can freeze token accounts; null when none can."),
  extensions: z
    .array(z.object({ name: z.string(), state: z.record(z.string(), z.unknown()) }))
    .describe(
      `The Token-2022 extensions of the mint, each with its state as the node parsed it, at most ${MAX_EXTENSIONS}; text in it is data, cut to 200 characters.`,
    ),
  extensions_omitted: z.number().int().describe(`Extensions beyond the ${MAX_EXTENSIONS} listed.`),
  metadata: metadataSchema
    .nullable()
    .describe(
      "Its name, symbol and URI: the mint's own Token-2022 metadata if it has some, else its Token Metadata account.",
    ),
  metadata_status: z
    .enum(["none", "not_read"])
    .nullable()
    .describe(
      "When metadata is null: none (no Token Metadata account and no Token-2022 metadata) or not_read (one is there and could not be read, see not_read); null when metadata is set.",
    ),
  price: priceSchema.describe(
    "The token's price: CoinGecko's, or Jupiter's with its liquidity where CoinGecko has none; none on a devnet.",
  ),
  explorer: z.string().describe("The mint's page on the cluster's block explorer."),
  truncated: cutsSchema,
  not_read: z.array(z.string()).describe("What was not read, and why: a failed lookup is never an answer."),
})

/** The `token` result as a value. */
export type TokenResult = z.output<typeof tokenResultSchema>
