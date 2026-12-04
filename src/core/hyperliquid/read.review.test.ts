import { describe, expect, test } from "bun:test"
import { ME } from "./read.account.fixtures"
import { BASE, DAY, HOUR, isoMs } from "./read.history.fixtures"
import { bodiesOf } from "./read.paging.fixtures"
import { WINDOW, mixedRig } from "./read.review.fixtures"

const USDC = "USDC"

describe("review of a mixed account", () => {
  test("names the network, the address and the window, and what was read of each series", async () => {
    const { review } = mixedRig()
    const result = await review(WINDOW)

    expect(result).toMatchObject({
      network: "mainnet",
      address: ME.shown,
      window: { start: isoMs(BASE), end: isoMs(BASE + DAY) },
      coverage: {
        fills: { read: 9, from: isoMs(BASE + 1), to: isoMs(BASE + 9), complete: true },
        payments: { read: 4, from: isoMs(BASE + HOUR), to: isoMs(BASE + 5 * HOUR), complete: true },
      },
    })
    expect(result).not.toHaveProperty("coin")
  })

  test("lists each market with its figures to the digit, the largest volume first and funding-only markets last", async () => {
    const { review } = mixedRig()
    const { markets, markets_omitted } = await review(WINDOW)

    expect(markets_omitted).toBe(0)
    expect(markets.map((market) => market.coin)).toEqual(["BTC", "ETH", "xyz:GOLD", "@107", "SOL"])
    expect(markets.map((market) => market.kind)).toEqual(["perp", "perp", "perp", "spot", "perp"])
    expect(markets[0]).toEqual({
      coin: "BTC",
      kind: "perp",
      fills: 3,
      buys: 1,
      sells: 2,
      taker_fills: 2,
      maker_fills: 1,
      volume: "20850.1",
      closed_pnl: "-124.75",
      fees: [{ token: USDC, amount: "8.595" }],
      builder_fees: [],
      liquidations: { of_account: 0, of_others: 1, unknown: 0 },
      funding: { payments: 2, net: "-0.75", paid: "-1.25", received: "0.5" },
      net: { amount: "-134.095", token: USDC },
      first_fill: isoMs(BASE + 1),
      last_fill: isoMs(BASE + 3),
    })
    expect(markets[1]).toEqual({
      coin: "ETH",
      kind: "perp",
      fills: 2,
      buys: 1,
      sells: 1,
      taker_fills: 2,
      maker_fills: 0,
      volume: "9100",
      closed_pnl: "100",
      fees: [{ token: USDC, amount: "4.26" }],
      builder_fees: [],
      liquidations: { of_account: 0, of_others: 0, unknown: 0 },
      funding: { payments: 0, net: "0", paid: "0", received: "0" },
      net: { amount: "95.74", token: USDC },
      first_fill: isoMs(BASE + 4),
      last_fill: isoMs(BASE + 5),
    })
  })

  test("a builder perp carries its builder fees, which are already part of its fees", async () => {
    const { review } = mixedRig()
    const gold = (await review(WINDOW)).markets[2]

    expect(gold).toEqual({
      coin: "xyz:GOLD",
      kind: "perp",
      fills: 2,
      buys: 1,
      sells: 1,
      taker_fills: 2,
      maker_fills: 0,
      volume: "4810",
      closed_pnl: "10",
      fees: [{ token: USDC, amount: "2.5" }],
      builder_fees: [{ token: USDC, amount: "0.5" }],
      liquidations: { of_account: 0, of_others: 0, unknown: 0 },
      funding: { payments: 1, net: "0.75", paid: "0", received: "0.75" },
      net: { amount: "8.25", token: USDC },
      first_fill: isoMs(BASE + 6),
      last_fill: isoMs(BASE + 7),
    })
  })

  test("a spot pair has fees in each token it paid them in, no funding and no net", async () => {
    const { review } = mixedRig()
    const spot = (await review(WINDOW)).markets[3]

    expect(spot).toMatchObject({
      coin: "@107",
      kind: "spot",
      fills: 2,
      volume: "424",
      closed_pnl: "0",
      fees: [
        { token: "HYPE", amount: "0.01" },
        { token: USDC, amount: "0.124" },
      ],
      funding: null,
      net: null,
      first_fill: isoMs(BASE + 8),
      last_fill: isoMs(BASE + 9),
    })
    expect(spot?.net_reason).toContain("spot pair")
  })

  test("a perp with funding and no fills has zero fill figures, its funding and no net", async () => {
    const { review } = mixedRig()
    const sol = (await review(WINDOW)).markets[4]

    expect(sol).toEqual({
      coin: "SOL",
      kind: "perp",
      fills: 0,
      buys: 0,
      sells: 0,
      taker_fills: 0,
      maker_fills: 0,
      volume: "0",
      closed_pnl: "0",
      fees: [],
      builder_fees: [],
      liquidations: { of_account: 0, of_others: 0, unknown: 0 },
      funding: { payments: 1, net: "-0.5", paid: "-0.5", received: "0" },
      net: null,
      net_reason: expect.stringContaining("no fills"),
      first_fill: null,
      last_fill: null,
    })
  })

  test("totals add every market, per token for the fees, with no total net", async () => {
    const { review } = mixedRig()
    const { totals } = await review(WINDOW)

    expect(totals).toEqual({
      fills: 9,
      markets: 5,
      volume: "35184.1",
      closed_pnl: "-14.75",
      liquidations: { of_account: 0, of_others: 1, unknown: 0 },
      funding: { payments: 4, net: "-0.5", paid: "-1.75", received: "1.25" },
      fees: [
        { token: "HYPE", amount: "0.01" },
        { token: USDC, amount: "15.479" },
      ],
      builder_fees: [{ token: USDC, amount: "0.5" }],
    })
  })

  test("asks for the window's fills and funding once each, as the engine does, and nothing else", async () => {
    const { fake, review } = mixedRig()
    await review(WINDOW)

    expect(fake.requests.map((request) => request.type).sort()).toEqual(["userFillsByTime", "userFunding"])
    expect(bodiesOf(fake, "userFillsByTime")).toEqual([
      { type: "userFillsByTime", user: ME.lower, startTime: BASE, endTime: BASE + DAY },
    ])
    expect(bodiesOf(fake, "userFunding")).toEqual([
      { type: "userFunding", user: ME.lower, startTime: BASE, endTime: BASE + DAY },
    ])
  })
})
