import { describe, expect, test } from "bun:test"
import { ME } from "./read.account.fixtures"
import { BASE, HOUR } from "./read.history.fixtures"
import { WINDOW, reviewRig } from "./read.review.fixtures"

function account() {
  const rig = reviewRig()
  return { ...rig, account: rig.fake.mainnet.account(ME.lower) }
}

describe("net of a market", () => {
  test("is closed PnL less fees plus funding, in the token the fees are in, whatever that token is", async () => {
    const { account: fills, review } = account()
    fills
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "1.0", time: BASE, fee: "0.5", feeToken: "USDH" })
      .addFill({
        coin: "BTC",
        side: "A",
        price: "110.0",
        size: "1.0",
        time: BASE + 1,
        fee: "0.25",
        closedPnl: "10.0",
        feeToken: "USDH",
      })
      .addFundingPayment({ coin: "BTC", time: BASE + HOUR, usdc: "-0.125" })
    const [market] = (await review(WINDOW)).markets

    expect(market?.net).toEqual({ amount: "9.125", token: "USDH" })
    expect(market?.net_reason).toBeUndefined()
  })

  test("takes a rebate as money in: a negative fee raises it", async () => {
    const { account: fills, review } = account()
    fills
      .addFill({ coin: "ETH", side: "B", price: "100.0", size: "1.0", time: BASE, fee: "-0.5", crossed: false })
      .addFill({ coin: "ETH", side: "A", price: "110.0", size: "1.0", time: BASE + 1, fee: "0.25", closedPnl: "-3.0" })
    const [market] = (await review(WINDOW)).markets

    expect(market?.fees).toEqual([{ token: "USDC", amount: "-0.25" }])
    expect(market?.net).toEqual({ amount: "-2.75", token: "USDC" })
  })

  test("is null for a perp whose fees are in several tokens, and says so; nothing is converted", async () => {
    const { account: fills, review } = account()
    fills
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "1.0", time: BASE, fee: "0.5", feeToken: "USDC" })
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "1.0", time: BASE + 1, fee: "0.5", feeToken: "USDH" })
    const [market] = (await review(WINDOW)).markets

    expect(market?.fees.map((fee) => fee.token)).toEqual(["USDC", "USDH"])
    expect(market?.net).toBeNull()
    expect(market?.net_reason).toContain("more than one token")
  })

  test("is null for a spot pair, whatever its fees are in", async () => {
    const { account: fills, review } = account()
    fills.addFill({ coin: "@107", side: "B", price: "30.0", size: "1.0", time: BASE, fee: "0.01", feeToken: "HYPE" })
    const [market] = (await review(WINDOW)).markets

    expect(market).toMatchObject({ kind: "spot", funding: null, net: null })
    expect(market?.net_reason).toContain("spot pair")
  })

  test("is null for a perp with funding and no fills, since no token of its figures is known", async () => {
    const { account: fills, review } = account()
    fills.addFundingPayment({ coin: "ETH", time: BASE, usdc: "1.5" })
    const [market] = (await review(WINDOW)).markets

    expect(market?.funding).toEqual({ payments: 1, net: "1.5", paid: "0", received: "1.5" })
    expect(market?.net).toBeNull()
    expect(market?.net_reason).toContain("no fills")
  })

  test("a perp with fills and no funding has its net from its fills alone, with zero funding", async () => {
    const { account: fills, review } = account()
    fills.addFill({ coin: "SOL", side: "A", price: "10.0", size: "1.0", time: BASE, fee: "0.1", closedPnl: "2.0" })
    const [market] = (await review(WINDOW)).markets

    expect(market?.funding).toEqual({ payments: 0, net: "0", paid: "0", received: "0" })
    expect(market?.net).toEqual({ amount: "1.9", token: "USDC" })
  })
})

describe("funding joined by coin", () => {
  test("a coin's payments go to the market its fills are of, and a coin seen only in payments is its own market", async () => {
    const { account: fills, review } = account()
    fills
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "1.0", time: BASE })
      .addFundingPayment({ coin: "BTC", time: BASE + HOUR, usdc: "-2.0" })
      .addFundingPayment({ coin: "ETH", time: BASE + HOUR, usdc: "1.0" })
      .addFundingPayment({ coin: "ETH", time: BASE + 2 * HOUR, usdc: "-0.25" })
    const { markets, totals } = await review(WINDOW)

    expect(markets.map((market) => [market.coin, market.fills, market.funding?.payments, market.funding?.net])).toEqual(
      [
        ["BTC", 1, 1, "-2"],
        ["ETH", 0, 2, "0.75"],
      ],
    )
    expect(totals).toMatchObject({ fills: 1, markets: 2, funding: { payments: 3, net: "-1.25" } })
  })

  test("markets with funding only come after those with fills, by name, however small the fills' volume", async () => {
    const { account: fills, review } = account()
    fills
      .addFill({ coin: "TINY", side: "B", price: "0.5", size: "1.0", time: BASE })
      .addFundingPayment({ coin: "ZZZ", time: BASE + HOUR, usdc: "9.0" })
      .addFundingPayment({ coin: "AAA", time: BASE + HOUR, usdc: "9.0" })
    const { markets } = await review(WINDOW)

    expect(markets.map((market) => market.coin)).toEqual(["TINY", "AAA", "ZZZ"])
  })
})
