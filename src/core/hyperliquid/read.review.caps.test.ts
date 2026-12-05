import { describe, expect, test } from "bun:test"
import { ME } from "./read.account.fixtures"
import { BASE, DAY, HOUR, SECOND, isoMs } from "./read.history.fixtures"
import { bodiesOf } from "./read.paging.fixtures"
import { REVIEW_MARKETS_CAP } from "./read.review.schema"
import { WINDOW, mixedRig, reviewRig } from "./read.review.fixtures"

const KEPT = "newest 10000 fills, so a window that reaches before them reads as if it had none"
const EARLY = Date.UTC(2026, 0, 1)
const LONG_WINDOW = { start: isoMs(EARLY), end: isoMs(EARLY + 2500 * HOUR) }

describe("review's fills budget", () => {
  test("stops at two requests of 2000 fills, says the series is not complete, and sums only what it read", async () => {
    const { fake, review } = reviewRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 6000, from: BASE, stepMs: SECOND, fee: "0.5" })
    const result = await review(WINDOW)
    const lastRead = BASE + 3998 * SECOND

    expect(bodiesOf(fake, "userFillsByTime")).toEqual([
      { type: "userFillsByTime", user: ME.lower, startTime: BASE, endTime: BASE + DAY },
      { type: "userFillsByTime", user: ME.lower, startTime: BASE + 1999 * SECOND, endTime: BASE + DAY },
    ])
    expect(result.coverage.fills).toEqual({ read: 3999, from: isoMs(BASE), to: isoMs(lastRead), complete: false })
    expect(result.coverage.payments?.complete).toBe(true)
    expect(result.markets[0]).toMatchObject({
      coin: "BTC",
      fills: 3999,
      volume: "399900",
      fees: [{ amount: "1999.5" }],
    })
    expect(result.totals.fills).toBe(3999)
    expect(result.not_read).toHaveLength(2)
    expect(result.not_read[0]).toBe(
      `Any fills after ${isoMs(lastRead)} up to the window's end were not read: a review reads at most 4000 of an account's fills, so the markets' fill figures cover only up to there. A shorter window, or \`fills\` from that time paged with its \`next_cursor\`, reads the rest.`,
    )
    expect(result.not_read[1]).toContain(KEPT)
  })

  test("a window whose last answer is short is complete after two requests, with every fill read", async () => {
    const { fake, review } = reviewRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 2300, from: BASE, stepMs: SECOND })
    const result = await review(WINDOW)

    expect(bodiesOf(fake, "userFillsByTime")).toHaveLength(2)
    expect(result.coverage.fills).toMatchObject({ read: 2300, complete: true })
    expect(result.not_read).toHaveLength(1)
  })

  test("many fills at one millisecond are never counted twice across the two requests", async () => {
    const { fake, review } = reviewRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 2400, from: BASE, stepMs: SECOND, perStep: 10 })
    const result = await review(WINDOW)

    expect(result.coverage.fills).toEqual({
      read: 2400,
      from: isoMs(BASE),
      to: isoMs(BASE + 239 * SECOND),
      complete: true,
    })
    expect(result.totals.fills).toBe(2400)
  })
})

describe("review's funding budget", () => {
  test("stops at four requests of 500 payments, says so, and sums only what it read", async () => {
    const { fake, review } = reviewRig()
    fake.mainnet.account(ME.lower).addFundingPayments({ coin: "BTC", count: 2500, from: EARLY, usdc: "0.1" })
    const result = await review(LONG_WINDOW)
    const lastRead = EARLY + 1996 * HOUR

    expect(bodiesOf(fake, "userFunding").map((body) => body.startTime)).toEqual([
      EARLY,
      EARLY + 499 * HOUR,
      EARLY + 998 * HOUR,
      EARLY + 1497 * HOUR,
    ])
    expect(result.coverage.payments).toEqual({ read: 1997, from: isoMs(EARLY), to: isoMs(lastRead), complete: false })
    expect(result.coverage.fills).toMatchObject({ read: 0, complete: true })
    expect(result.markets[0]).toMatchObject({ coin: "BTC", funding: { payments: 1997, net: "199.7" } })
    expect(result.totals.funding).toEqual({ payments: 1997, net: "199.7", paid: "0", received: "199.7" })
    expect(result.not_read).toHaveLength(2)
    expect(result.not_read[0]).toBe(
      `Any payments after ${isoMs(lastRead)} up to the window's end were not read: a review reads at most 2000 of an account's payments, so the markets' funding figures cover only up to there. A shorter window, or \`payments\` from that time paged with its \`next_cursor\`, reads the rest.`,
    )
  })

  test("both series cut at once name both, the fills' sentence first", async () => {
    const { fake, review } = reviewRig()
    fake.mainnet
      .account(ME.lower)
      .addFillRun({ count: 6000, from: EARLY, stepMs: SECOND })
      .addFundingPayments({ coin: "BTC", count: 2500, from: EARLY, usdc: "0.1" })
    const result = await review(LONG_WINDOW)

    expect(result.not_read).toHaveLength(3)
    expect(result.not_read[0]).toStartWith("Any fills after")
    expect(result.not_read[1]).toStartWith("Any payments after")
    expect(result.not_read[2]).toContain(KEPT)
  })

  test("a coin filter counts the fills it scanned against the budget, and still names where the read stopped", async () => {
    const { fake, review } = reviewRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 4100, from: BASE, stepMs: SECOND, coin: "ETH" })
    const result = await review({ ...WINDOW, coin: "BTC" })

    expect(result.coverage.fills).toEqual({ read: 0, from: null, to: null, complete: false })
    expect(result.not_read[0]).toContain(`Any fills after ${isoMs(BASE + 3998 * SECOND)}`)
    expect(bodiesOf(fake, "userFillsByTime")).toHaveLength(2)
  })
})

describe("review of an empty account, and the 10000 rule", () => {
  test("an address the venue never saw reviews as empty, with the 10000 sentence", async () => {
    const { review } = reviewRig()
    const result = await review(WINDOW)

    expect(result).toMatchObject({
      markets: [],
      markets_omitted: 0,
      coverage: {
        fills: { read: 0, from: null, to: null, complete: true },
        payments: { read: 0, from: null, to: null, complete: true },
      },
      totals: {
        fills: 0,
        markets: 0,
        volume: "0",
        closed_pnl: "0",
        funding: { payments: 0, net: "0", paid: "0", received: "0" },
        fees: [],
        builder_fees: [],
      },
    })
    expect(result.not_read).toEqual([expect.stringContaining(KEPT)])
  })

  test("is said on a review that read everything, too", async () => {
    const { review } = mixedRig()

    expect((await review(WINDOW)).not_read).toEqual([expect.stringContaining(KEPT)])
  })
})

describe("review's markets cap", () => {
  test("lists the 50 of the largest volume and counts the rest, while the totals cover all", async () => {
    const { fake, review } = reviewRig()
    const account = fake.mainnet.account(ME.lower)
    for (let index = 1; index <= REVIEW_MARKETS_CAP + 10; index++) {
      account.addFill({ coin: `C${index}`, side: "B", price: "10.0", size: `${100 - index}.0`, time: BASE + index })
    }
    const result = await review(WINDOW)

    expect(result.markets).toHaveLength(REVIEW_MARKETS_CAP)
    expect(result.markets_omitted).toBe(10)
    expect(result.markets[0]?.coin).toBe("C1")
    expect(result.markets[REVIEW_MARKETS_CAP - 1]?.coin).toBe("C50")
    expect(result.totals).toMatchObject({ fills: 60, markets: 60 })
    expect(result.totals.volume).toBe("41700")
  })
})
