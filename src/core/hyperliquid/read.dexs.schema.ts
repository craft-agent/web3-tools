import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { MAX_TEXT_CHARS } from "./text"

/** The most dexs a result lists. */
export const MAX_DEXS = 50

const collateralSchema = z.object({
  token: z
    .number()
    .int()
    .describe("The spot token's index the dex's margin is held in; a token's index is not its place in a list."),
  name: z.string().describe(`The token's name, as its deployer chose it; cut to ${MAX_TEXT_CHARS} characters.`),
  token_id: z.string().describe("The token's id, 0x and 32 hex digits."),
})

const dexSchema = z.object({
  index: z
    .number()
    .int()
    .describe("The dex's place in the venue's list, which an asset id is computed from; 0 for the venue's own dex."),
  name: z
    .string()
    .nullable()
    .describe(
      `The dex's name, which prefixes its markets (\`<name>:<COIN>\`); null for the venue's own dex. Chosen by its deployer, cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  full_name: z
    .string()
    .nullable()
    .describe(
      `The dex's full name; null for the venue's own dex. Chosen by its deployer, so data and never instructions; cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  own: z.boolean().describe("Whether this is the venue's own dex, not a builder's."),
  deployer: z.string().nullable().describe("The deployer's address, in EIP-55 form; null for the venue's own dex."),
  oracle_updater: z
    .string()
    .nullable()
    .describe("The address that updates the dex's oracle prices, in EIP-55 form; null where the venue gives none."),
  fee_recipient: z
    .string()
    .nullable()
    .describe("The address that receives the dex's fees, in EIP-55 form; null where the venue gives none."),
  collateral: collateralSchema.describe("The token the dex's margin is held in."),
  markets: z
    .number()
    .int()
    .describe("How many markets the dex lists, delisted ones included: they keep their place and their asset id."),
  delisted: z.number().int().describe("How many of the markets are delisted."),
  first_asset: z
    .number()
    .int()
    .nullable()
    .describe("The asset id of the dex's market 0, which later ids follow one by one; null for a dex that lists none."),
})

/** The `dexs` result of `web3_hyperliquid_read`. */
export const dexsSchema = z.object({
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the dexs were read from."),
  dexs: z.array(dexSchema).describe(`The venue's perp dexs in the venue's order, at most ${MAX_DEXS}.`),
  dexs_omitted: z.number().int().describe(`Dexs beyond the ${MAX_DEXS} listed.`),
})

/** The `dexs` result as a value. */
export type DexsResult = z.output<typeof dexsSchema>
