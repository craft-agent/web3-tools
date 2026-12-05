import { describe, expect, test } from "bun:test"
import { ME, OTHER } from "./read.account.fixtures"
import { BASE } from "./read.history.fixtures"
import { WINDOW, reviewRig } from "./read.review.fixtures"

const MARK = { markPx: "100.0", method: "market" }

function account() {
  const rig = reviewRig()
  return { ...rig, account: rig.fake.mainnet.account(ME.lower) }
}

describe("review's liquidations say whose", () => {
  test("a fill of each kind is counted apart: the account's own, another account's, and one that names none", async () => {
    const { account: fills, review } = account()
    fills
      .addFill({
        coin: "BTC",
        side: "A",
        price: "100.0",
        size: "1.0",
        time: BASE,
        liquidation: { ...MARK, liquidatedUser: ME.lower },
      })
      .addFill({
        coin: "BTC",
        side: "B",
        price: "100.0",
        size: "1.0",
        time: BASE + 1,
        liquidation: { ...MARK, liquidatedUser: OTHER.lower },
      })
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "1.0", time: BASE + 2, liquidation: MARK })
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "1.0", time: BASE + 3 })
    const [market] = (await review(WINDOW)).markets

    expect(market?.fills).toBe(4)
    expect(market?.liquidations).toEqual({ of_account: 1, of_others: 1, unknown: 1 })
  })

  test("the address is compared in lower case, however the venue writes it", async () => {
    const { account: fills, review } = account()
    fills.addFill({
      coin: "BTC",
      side: "A",
      price: "100.0",
      size: "1.0",
      time: BASE,
      liquidation: { ...MARK, liquidatedUser: ME.shown },
    })
    const [market] = (await review(WINDOW)).markets

    expect(market?.liquidations).toEqual({ of_account: 1, of_others: 0, unknown: 0 })
  })

  test("the totals add the markets' counts, and a market with none has zeros", async () => {
    const { account: fills, review } = account()
    fills
      .addFill({
        coin: "BTC",
        side: "A",
        price: "100.0",
        size: "2.0",
        time: BASE,
        liquidation: { ...MARK, liquidatedUser: ME.lower },
      })
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "1.0", time: BASE + 1, liquidation: MARK })
      .addFill({
        coin: "ETH",
        side: "A",
        price: "100.0",
        size: "1.5",
        time: BASE + 2,
        liquidation: { ...MARK, liquidatedUser: ME.lower },
      })
      .addFill({
        coin: "ETH",
        side: "B",
        price: "100.0",
        size: "1.0",
        time: BASE + 3,
        liquidation: { ...MARK, liquidatedUser: OTHER.lower },
      })
      .addFill({ coin: "SOL", side: "B", price: "100.0", size: "1.0", time: BASE + 4 })
    const { markets, totals } = await review(WINDOW)

    expect(markets.map((market) => [market.coin, market.liquidations])).toEqual([
      ["BTC", { of_account: 1, of_others: 0, unknown: 1 }],
      ["ETH", { of_account: 1, of_others: 1, unknown: 0 }],
      ["SOL", { of_account: 0, of_others: 0, unknown: 0 }],
    ])
    expect(totals.liquidations).toEqual({ of_account: 2, of_others: 1, unknown: 1 })
  })
})
