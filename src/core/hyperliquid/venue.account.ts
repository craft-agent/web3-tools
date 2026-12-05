import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { addressSchema } from "./venue.dexs"
import { timeAnswer } from "./venue.time"

/** `YYYY-MM-DD`, the shape of a day in the fee answer's volumes. */
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** `userRole`'s `data`: the master of a sub-account and the account an agent signs for. */
const roleDataSchema = z.looseObject({ master: addressSchema.optional(), user: addressSchema.optional() })

/** `userRole`: the venue's word for what an address is, with the address it points to for a sub-account or an agent. */
export const userRoleAnswer = z.looseObject({ role: z.string(), data: roleDataSchema.optional() })

/** The answer of `userRole`. */
export type UserRoleAnswer = z.output<typeof userRoleAnswer>

/** `userAbstraction`: the venue's word for how the account keeps its balances, as a JSON string. */
export const userAbstractionAnswer = z.string()

const stakingDiscountSchema = z.looseObject({ bpsOfMaxSupply: decimalAnswer, discount: decimalAnswer })

const dailyVolumeSchema = z.looseObject({
  date: z.string().regex(DAY_PATTERN),
  userCross: decimalAnswer,
  userAdd: decimalAnswer,
})

const feeScheduleSchema = z.looseObject({
  cross: decimalAnswer,
  add: decimalAnswer,
  spotCross: decimalAnswer,
  spotAdd: decimalAnswer,
})

/** `userFees`, as far as `account` reads it: the account's rates, the base schedule and the daily volumes, oldest first. */
export const userFeesAnswer = z.looseObject({
  userCrossRate: decimalAnswer,
  userAddRate: decimalAnswer,
  userSpotCrossRate: decimalAnswer,
  userSpotAddRate: decimalAnswer,
  activeReferralDiscount: decimalAnswer,
  activeStakingDiscount: stakingDiscountSchema.nullish(),
  feeSchedule: feeScheduleSchema,
  dailyUserVlm: z.array(dailyVolumeSchema),
})

/** The answer of `userFees`. */
export type UserFeesAnswer = z.output<typeof userFeesAnswer>

const spotBalanceSchema = z.looseObject({
  coin: z.string(),
  token: z.number().int().nonnegative().nullish(),
  total: decimalAnswer,
  hold: decimalAnswer,
  entryNtl: decimalAnswer,
})

/**
 * `spotClearinghouseState`: the spot balances; a special balance may carry no token index. An account that keeps one
 * balance for spot and perp also gets what is available of each token after maintenance, as `[token index, figure]`
 * pairs; a list that does not read as that is taken for no list, since a move only holds itself to it.
 */
export const spotStateAnswer = z.looseObject({
  balances: z.array(spotBalanceSchema),
  tokenToAvailableAfterMaintenance: z
    .array(z.tuple([z.number().int().nonnegative(), decimalAnswer]))
    .optional()
    .catch(undefined),
})

/** The answer of `spotClearinghouseState`. */
export type SpotStateAnswer = z.output<typeof spotStateAnswer>

/** One balance of `spotClearinghouseState`. */
export type SpotBalanceAnswer = z.output<typeof spotBalanceSchema>

const marginSummarySchema = z.looseObject({
  accountValue: decimalAnswer,
  totalNtlPos: decimalAnswer,
  totalRawUsd: decimalAnswer,
  totalMarginUsed: decimalAnswer,
})

const positionSchema = z.looseObject({
  coin: z.string().min(1),
  szi: decimalAnswer,
  entryPx: decimalAnswer,
  positionValue: decimalAnswer,
  unrealizedPnl: decimalAnswer,
  returnOnEquity: decimalAnswer,
  liquidationPx: decimalAnswer.nullable(),
  marginUsed: decimalAnswer,
  maxLeverage: z.number().int().nonnegative(),
  leverage: z.looseObject({
    type: z.enum(["cross", "isolated"]),
    value: z.number().int().nonnegative(),
    rawUsd: decimalAnswer.optional(),
  }),
  cumFunding: z.looseObject({ allTime: decimalAnswer, sinceOpen: decimalAnswer, sinceChange: decimalAnswer }),
})

/** One open position of a dex's `clearinghouseState`. */
export type PositionAnswer = z.output<typeof positionSchema>

/** `clearinghouseState`: one dex's account state; `szi` is signed, negative for a short. */
export const perpStateAnswer = z.looseObject({
  marginSummary: marginSummarySchema,
  crossMarginSummary: marginSummarySchema,
  crossMaintenanceMarginUsed: decimalAnswer,
  withdrawable: decimalAnswer,
  time: timeAnswer,
  assetPositions: z.array(z.looseObject({ position: positionSchema })),
})

/** The answer of `clearinghouseState`. */
export type PerpStateAnswer = z.output<typeof perpStateAnswer>

/**
 * `activeAssetData`: the leverage the account has set on one market, cross or isolated, with or without a position
 * (the other fields it carries, such as what the account can still trade, are not read).
 */
export const activeAssetAnswer = z.looseObject({
  leverage: z.looseObject({ type: z.enum(["cross", "isolated"]), value: z.number().int().positive() }),
})

/** The answer of `activeAssetData`. */
export type ActiveAssetAnswer = z.output<typeof activeAssetAnswer>
