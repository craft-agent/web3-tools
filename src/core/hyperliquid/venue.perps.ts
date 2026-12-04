import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"

const perpMarketSchema = z.looseObject({
  name: z.string(),
  szDecimals: z.number().int().nonnegative(),
  maxLeverage: z.number().int().nonnegative(),
  isDelisted: z.boolean().optional(),
  onlyIsolated: z.boolean().optional(),
  marginMode: z.string().optional(),
})

const perpMetaSchema = z.looseObject({
  universe: z.array(perpMarketSchema),
  collateralToken: z.number().int().nonnegative(),
})

/** One market's figures; they carry no name, so they belong to the market at the same place in the universe. */
const perpFiguresSchema = z.looseObject({
  funding: decimalAnswer,
  openInterest: decimalAnswer,
  oraclePx: decimalAnswer,
  markPx: decimalAnswer,
  midPx: decimalAnswer.nullable(),
  premium: decimalAnswer.nullable(),
  prevDayPx: decimalAnswer,
  dayNtlVlm: decimalAnswer,
  dayBaseVlm: decimalAnswer,
  impactPxs: z.tuple([decimalAnswer, decimalAnswer]).nullable(),
})

/**
 * `metaAndAssetCtxs`: a dex's meta and one set of figures per universe entry, in the same order, which is the only
 * link between a market and its figures.
 */
export const perpListingAnswer = z.tuple([perpMetaSchema, z.array(perpFiguresSchema)])

/** One market of `metaAndAssetCtxs`' universe. */
export type PerpMarketAnswer = z.output<typeof perpMarketSchema>

/** One market's figures of `metaAndAssetCtxs`. */
export type PerpFiguresAnswer = z.output<typeof perpFiguresSchema>
