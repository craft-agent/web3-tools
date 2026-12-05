import { z } from "zod"
import { isEvmAddress } from "../evm/address"

/** `0x` and 32 hex digits, the shape of a spot token's `tokenId`. */
const TOKEN_ID_PATTERN = /^0x[0-9a-fA-F]{32}$/

/** An EVM address in any case, as the venue writes one. */
export const addressSchema = z.string().refine(isEvmAddress)

/**
 * One builder dex of `perpDexs`, as far as `dexs` reads it. Every venue answer is read with a loose object: a key
 * the read does not use is ignored, so the venue adding one breaks nothing, while a used field that is missing or
 * mistyped fails the read.
 */
const perpDexSchema = z.looseObject({
  name: z.string().min(1),
  fullName: z.string(),
  deployer: addressSchema,
  oracleUpdater: addressSchema.nullable(),
  feeRecipient: addressSchema.nullable(),
})

/** `perpDexs`: `null` for the venue's own dex, then the builder dexs, in the order that fixes their indexes. */
export const perpDexsAnswer = z.tuple([z.null()], perpDexSchema)

/** One builder dex of `perpDexs`. */
export type PerpDexAnswer = z.output<typeof perpDexSchema>

const perpMarketSchema = z.looseObject({
  name: z.string(),
  isDelisted: z.boolean().optional(),
})

const perpMetaSchema = z.looseObject({
  universe: z.array(perpMarketSchema),
  collateralToken: z.number().int().nonnegative(),
})

/** `allPerpMetas`: one meta for each dex of `perpDexs`, in the same order, which is the only link between them. */
export const allPerpMetasAnswer = z.array(perpMetaSchema)

/** One dex's meta of `allPerpMetas`. */
export type PerpMetaAnswer = z.output<typeof perpMetaSchema>

/** One spot token as far as `dexs` reads it; a token's identity is its `index` and `tokenId`, never its name. */
export const spotTokenSchema = z.looseObject({
  name: z.string(),
  index: z.number().int().nonnegative(),
  tokenId: z.string().regex(TOKEN_ID_PATTERN),
})

/** `spotMeta`: the spot tokens; a token's `index` is not its place in the list. */
export const spotMetaAnswer = z.looseObject({ tokens: z.array(spotTokenSchema) })

/** One token of `spotMeta`. */
export type SpotTokenAnswer = z.output<typeof spotTokenSchema>
