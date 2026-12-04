import { formatDecimal, formatExact, sum, times } from "./decimal"
import { ANSWER } from "./listing.shared"
import type { FeesView } from "./read.account.schema"
import { userFeesAnswer, type UserFeesAnswer } from "./venue.account"
import { decimalOf } from "./venue.decimal"
import type { Venue } from "./venue"

/** A rate as a fraction times this is in basis points. */
const BASIS_POINTS = 10_000n

/** The fraction digits a rate in basis points is shown to. */
const BPS_DECIMALS = 4

function rateView(rate: string): FeesView["perp"]["taker"] {
  return { rate, bps: formatDecimal(times(decimalOf(rate), BASIS_POINTS), BPS_DECIMALS) }
}

function volumeView(days: UserFeesAnswer["dailyUserVlm"]): FeesView["recent_volume"] {
  return {
    taker: formatExact(sum(days.map((day) => decimalOf(day.userCross)))),
    maker: formatExact(sum(days.map((day) => decimalOf(day.userAdd)))),
    days: days.length,
    from: days[0]?.date ?? null,
    to: days.at(-1)?.date ?? null,
  }
}

/**
 * The account's fee rates (`userFees`) with the base schedule and its volume over the days the venue gives, summed
 * exactly. The tier tables are not read. The venue gives a negative maker rate for a rebate; it is kept as it is.
 */
export async function readFees(venue: Venue, user: string): Promise<FeesView> {
  const fees = await venue.info({ type: "userFees", user }, userFeesAnswer, ANSWER.fees)
  const { feeSchedule, activeStakingDiscount } = fees
  return {
    perp: { taker: rateView(fees.userCrossRate), maker: rateView(fees.userAddRate) },
    spot: { taker: rateView(fees.userSpotCrossRate), maker: rateView(fees.userSpotAddRate) },
    referral_discount: fees.activeReferralDiscount,
    staking_discount: activeStakingDiscount
      ? { discount: activeStakingDiscount.discount, bps_of_max_supply: activeStakingDiscount.bpsOfMaxSupply }
      : null,
    schedule: {
      perp: { taker: feeSchedule.cross, maker: feeSchedule.add },
      spot: { taker: feeSchedule.spotCross, maker: feeSchedule.spotAdd },
    },
    recent_volume: volumeView(fees.dailyUserVlm),
  }
}
