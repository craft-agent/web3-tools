import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { timeAnswer } from "./venue.time"

/** The most fills `userFills` and `userFillsByTime` answer a request with. */
export const FILLS_RESPONSE_CAP = 2000

/** How many of an account's newest fills the venue serves at all: a window older than them answers as one with none. */
export const FILLS_KEPT = 10_000

const liquidationSchema = z.looseObject({
  liquidatedUser: z.string().optional(),
  markPx: decimalAnswer,
  method: z.string(),
})

const fillSchema = z.looseObject({
  coin: z.string().min(1),
  px: decimalAnswer,
  sz: decimalAnswer,
  side: z.enum(["B", "A"]),
  time: timeAnswer,
  startPosition: decimalAnswer,
  dir: z.string(),
  closedPnl: decimalAnswer,
  hash: z.string(),
  oid: z.number().int().nonnegative(),
  crossed: z.boolean(),
  fee: decimalAnswer,
  feeToken: z.string(),
  tid: z.number().int().nonnegative(),
  cloid: z.string().nullish(),
  builderFee: decimalAnswer.nullish(),
  liquidation: liquidationSchema.nullish(),
  twapId: z.number().int().nonnegative().nullish(),
})

/** One fill as the venue gives it; a builder fee is already part of `fee`. */
export type FillAnswer = z.output<typeof fillSchema>

/** `userFills` (newest first) and `userFillsByTime` (oldest first): an account's fills, of every dex and of spot. */
export const fillsAnswer = z.array(fillSchema)
