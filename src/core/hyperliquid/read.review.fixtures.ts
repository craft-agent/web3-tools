import { ME, OTHER, populateDexs } from "./read.account.fixtures"
import { populateSpot } from "./read.fixtures"
import { BASE, DAY, HOUR, historyRig, isoMs } from "./read.history.fixtures"
import type { ReviewResult } from "./read.review.schema"

/** The window the tests of `review` read: the day from `BASE`. */
export const WINDOW = { start: isoMs(BASE), end: isoMs(BASE + DAY) }

/** The fake with the read tool on it, and `review` as the tool answers it for `ME` unless told. */
export function reviewRig() {
  const rig = historyRig()
  return {
    ...rig,
    review: async (args: Record<string, unknown> = {}): Promise<ReviewResult> =>
      (await rig.call("review", { address: ME.shown, ...args })).review!,
  }
}

/**
 * `ME` as the tests of `review` read it, with the figures of each market worked out in the tests: two perps of the own
 * dex with fees in USDC (BTC with a rebate and a fill against another account's liquidation, ETH), a builder perp (`xyz:GOLD`) with builder fees, a
 * spot pair (`@107`, HYPE/USDC) whose buy paid its fee in HYPE, and funding on BTC, GOLD and on SOL, which has no fills.
 */
export function mixedRig() {
  const rig = reviewRig()
  populateSpot(rig.fake)
  populateDexs(rig.fake)
  rig.fake.mainnet
    .account(ME.lower)
    .addFill({ coin: "BTC", side: "B", price: "60000.0", size: "0.1", time: BASE + 1, fee: "3.0" })
    .addFill({
      coin: "BTC",
      side: "A",
      price: "61000.0",
      size: "0.05",
      time: BASE + 2,
      fee: "-0.3050",
      closedPnl: "25.5",
      crossed: false,
    })
    .addFill({
      coin: "BTC",
      side: "A",
      price: "59000.5",
      size: "0.2",
      time: BASE + 3,
      fee: "5.9",
      closedPnl: "-150.25",
      liquidation: { liquidatedUser: OTHER.lower, markPx: "59000.0", method: "market" },
    })
    .addFill({ coin: "ETH", side: "B", price: "3000.0", size: "2.0", time: BASE + 4, fee: "2.4" })
    .addFill({ coin: "ETH", side: "A", price: "3100.0", size: "1.0", time: BASE + 5, fee: "1.86", closedPnl: "100.0" })
    .addFill({
      coin: "xyz:GOLD",
      side: "B",
      price: "2400.0",
      size: "1.0",
      time: BASE + 6,
      fee: "1.2",
      builderFee: "0.2",
    })
    .addFill({
      coin: "xyz:GOLD",
      side: "A",
      price: "2410.0",
      size: "1.0",
      time: BASE + 7,
      fee: "1.3",
      builderFee: "0.3",
      closedPnl: "10.0",
    })
    .addFill({ coin: "@107", side: "B", price: "30.0", size: "10.0", time: BASE + 8, fee: "0.01", feeToken: "HYPE" })
    .addFill({ coin: "@107", side: "A", price: "31.0", size: "4.0", time: BASE + 9, fee: "0.124" })
    .addFundingPayment({ coin: "BTC", time: BASE + HOUR, usdc: "-1.25" })
    .addFundingPayment({ coin: "BTC", time: BASE + 2 * HOUR, usdc: "0.5" })
    .addFundingPayment({ coin: "xyz:GOLD", time: BASE + 3 * HOUR, usdc: "0.75" })
    .addFundingPayment({ coin: "SOL", time: BASE + 5 * HOUR, usdc: "-0.5" })
  return rig
}
