const DAY = 86_400_000

/** How many days of volume the fake gives, oldest first, as the venue does. */
const VOLUME_DAYS = 15

const DATE_LENGTH = 10

/** The rates of the venue's base schedule, which an account that is not in a tier and has no discount pays. */
const BASE_RATES = { cross: "0.00045", add: "0.00015", spotCross: "0.0007", spotAdd: "0.0004" } as const

/** An account's fees: its rates now, its discounts and the base schedule they come from. */
export type FakeFees = {
  userCrossRate: string
  userAddRate: string
  userSpotCrossRate: string
  userSpotAddRate: string
  activeReferralDiscount: string
  activeStakingDiscount: { bpsOfMaxSupply: string; discount: string } | null
  schedule: { cross: string; add: string; spotCross: string; spotAdd: string }
}

/** One day of an account's volume: what it took and what it added, in USD. */
export type FakeDailyVolume = { userCross: string; userAdd: string }

/** What an account pays when nothing is set: the base schedule, with no discount. */
export function baseFees(): FakeFees {
  return {
    userCrossRate: BASE_RATES.cross,
    userAddRate: BASE_RATES.add,
    userSpotCrossRate: BASE_RATES.spotCross,
    userSpotAddRate: BASE_RATES.spotAdd,
    activeReferralDiscount: "0.0",
    activeStakingDiscount: null,
    schedule: { ...BASE_RATES },
  }
}

/** The days of volume an account has when none is set: 15 days of figures that differ by day, or of zeros. */
export function defaultVolumes(active: boolean): FakeDailyVolume[] {
  return Array.from({ length: VOLUME_DAYS }, (_, day) =>
    active ? { userCross: `${1000 + day * 10}.5`, userAdd: `${200 + day}.25` } : { userCross: "0.0", userAdd: "0.0" },
  )
}

/** The answer to `userFees`: `volumes` are the newest days, the last of them the day of `now`. */
export function fakeFeesAnswer(fees: FakeFees, volumes: readonly FakeDailyVolume[], now: number): unknown {
  const { schedule, ...rates } = fees
  return {
    ...rates,
    stakingLink: null,
    trial: null,
    feeSchedule: {
      ...schedule,
      referralDiscount: "0.04",
      tiers: { vip: [], mm: [] },
      stakingDiscountTiers: [],
    },
    dailyUserVlm: volumes.map((volume, place) => ({
      date: new Date(now - (volumes.length - 1 - place) * DAY).toISOString().slice(0, DATE_LENGTH),
      ...volume,
      exchange: "2000000000.0",
    })),
  }
}
