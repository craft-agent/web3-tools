import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { addressSchema, spotTokenSchema } from "./venue.dexs"

const nonNegativeInt = z.number().int().nonnegative()

const evmContractSchema = z.looseObject({ address: addressSchema })

const spotTokenDetailSchema = spotTokenSchema.extend({
  szDecimals: nonNegativeInt,
  weiDecimals: nonNegativeInt,
  isCanonical: z.boolean(),
  fullName: z.string().nullable(),
  evmContract: evmContractSchema.nullable(),
})

const spotPairSchema = z.looseObject({
  name: z.string(),
  tokens: z.tuple([nonNegativeInt, nonNegativeInt]),
  index: nonNegativeInt,
  isCanonical: z.boolean(),
})

/** One pair's figures, found by `coin` (the pair's name), never by place: the list has other entries, in another order. */
const spotFiguresSchema = z.looseObject({
  coin: z.string(),
  markPx: decimalAnswer,
  midPx: decimalAnswer.nullable(),
  prevDayPx: decimalAnswer,
  dayNtlVlm: decimalAnswer,
  dayBaseVlm: decimalAnswer,
  circulatingSupply: decimalAnswer,
  totalSupply: decimalAnswer,
})

const spotMetaDetailSchema = z.looseObject({
  tokens: z.array(spotTokenDetailSchema),
  universe: z.array(spotPairSchema),
})

/**
 * `spotMetaAndAssetCtxs`: the tokens, the pairs and the figures. A token's and a pair's `index` is not its place in
 * its list, and the figures hold more entries than there are pairs.
 */
export const spotListingAnswer = z.tuple([spotMetaDetailSchema, z.array(spotFiguresSchema)])

/** One spot token of `spotMetaAndAssetCtxs`, with the details `spots` shows. */
export type SpotTokenDetailAnswer = z.output<typeof spotTokenDetailSchema>

/** One pair of `spotMetaAndAssetCtxs`' universe. */
export type SpotPairAnswer = z.output<typeof spotPairSchema>

/** One entry of `spotMetaAndAssetCtxs`' figures. */
export type SpotFiguresAnswer = z.output<typeof spotFiguresSchema>
