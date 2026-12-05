import { z } from "zod"
import { decimalAnswer } from "./venue.decimal"
import { timeAnswer } from "./venue.time"

/**
 * The smallest number of rows the venue documents as the most one response holds (funding payments and ledger updates;
 * the venue's actual caps are larger and not relied on). An answer with fewer rows cannot have been cut by a cap.
 */
export const HISTORY_CAP_FLOOR = 500

/** One funding payment: the venue's `usdc` is signed (negative is paid by the account), in the dex's collateral token. */
const paymentSchema = z.looseObject({
  time: timeAnswer,
  hash: z.string(),
  delta: z.looseObject({
    type: z.literal("funding"),
    coin: z.string().min(1),
    usdc: decimalAnswer,
    szi: decimalAnswer,
    fundingRate: decimalAnswer,
    nSamples: z.number().int().nullish(),
  }),
})

/** One funding payment of `userFunding`. */
export type PaymentAnswer = z.output<typeof paymentSchema>

/** `userFunding`: the funding an account paid and received, oldest first from the start time, of every dex. */
export const paymentsAnswer = z.array(paymentSchema)

const ledgerUpdateSchema = z.looseObject({
  time: timeAnswer,
  hash: z.string(),
  delta: z.looseObject({ type: z.string() }),
})

/** One update of `userNonFundingLedgerUpdates`: a delta of a type that may be one the read has never seen. */
export type LedgerUpdateAnswer = z.output<typeof ledgerUpdateSchema>

/** `userNonFundingLedgerUpdates`: what moved an account's funds outside trading, oldest first from the start time. */
export const ledgerAnswer = z.array(ledgerUpdateSchema)
