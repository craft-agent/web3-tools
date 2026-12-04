import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME } from "./read.account.fixtures"
import { BASE, HOUR, SECOND, historyRig, isoMs } from "./read.history.fixtures"

const NAMES = ["day", "week", "month", "all_time", "perp_day", "perp_week", "perp_month", "perp_all_time"]

const DAY_SERIES = {
  accountValue: [
    [BASE, "100.0"],
    [BASE + HOUR, "120.5"],
    [BASE + 2 * HOUR, "90.25"],
  ] as [number, string][],
  pnl: [
    [BASE, "0.0"],
    [BASE + HOUR, "20.5"],
    [BASE + 2 * HOUR, "-9.75"],
  ] as [number, string][],
  volume: "1500.5",
}

/** `count` points an hour apart from `BASE`, the account value `1000 + index` and the PnL `index`. */
function series(count: number) {
  const points = Array.from({ length: count }, (_, index) => BASE + index * HOUR)
  return {
    accountValue: points.map((time, index): [number, string] => [time, `${1000 + index}.0`]),
    pnl: points.map((time, index): [number, string] => [time, `${index}.5`]),
  }
}

describe("performance, every period", () => {
  test("summarizes the eight periods in order, each with its volume, points, times and exact change", async () => {
    const { fake, performance } = historyRig()
    fake.mainnet.account(ME.lower).setPortfolioPeriod("day", DAY_SERIES)
    const { periods } = await performance()

    expect(periods.map((period) => period.period)).toEqual(NAMES)
    expect(periods.map((period) => period.perp_only)).toEqual([false, false, false, false, true, true, true, true])
    expect(periods[0]).toEqual({
      period: "day",
      perp_only: false,
      read: true,
      volume: "1500.5",
      points: 3,
      from: "2026-06-10T00:00:00.000Z",
      to: "2026-06-10T02:00:00.000Z",
      account_value: { first: "100.0", last: "90.25", min: "90.25", max: "120.5" },
      pnl: { first: "0.0", last: "-9.75", change: "-9.75" },
    })
  })

  test("a period with no points has null figures and its volume, and an address never seen has all eight so", async () => {
    const { performance } = historyRig()
    const result = await performance()

    expect(result.history).toBeNull()
    for (const period of result.periods) {
      expect(period).toMatchObject({
        read: true,
        volume: "0.0",
        points: 0,
        from: null,
        to: null,
        account_value: { first: null, last: null, min: null, max: null },
        pnl: { first: null, last: null, change: null },
      })
    }
  })

  test("a period the venue did not return is listed as not read, never as zeros, and an unknown one is passed through", async () => {
    const { fake, performance } = historyRig()
    fake.mainnet
      .account(ME.lower)
      .dropPortfolioPeriod("perpWeek")
      .setPortfolioPeriod("yearToDate", { ...DAY_SERIES })
    const { periods } = await performance()

    expect(periods).toHaveLength(9)
    expect(periods.find((period) => period.period === "perp_week")).toEqual({
      period: "perp_week",
      perp_only: true,
      read: false,
      volume: null,
      points: null,
      from: null,
      to: null,
      account_value: null,
      pnl: null,
    })
    expect(periods[8]).toMatchObject({ period: "yearToDate", perp_only: null, read: true, points: 3 })
  })

  test("is one request, whichever the form", async () => {
    const { fake, performance } = historyRig()
    await performance()
    await performance({ period: "week" })

    expect(fake.requests.map((request) => request.body)).toEqual([
      { type: "portfolio", user: ME.lower },
      { type: "portfolio", user: ME.lower },
    ])
  })
})

describe("performance, one period", () => {
  test("gives that period's summary alone, and its history with the two series joined by time", async () => {
    const { fake, performance } = historyRig()
    fake.mainnet.account(ME.lower).setPortfolioPeriod("perpAllTime", DAY_SERIES)
    const result = await performance({ period: "perp_all_time" })

    expect(result.periods).toHaveLength(1)
    expect(result.periods[0]).toMatchObject({ period: "perp_all_time", perp_only: true, points: 3 })
    expect(result.history).toEqual({
      columns: ["time", "account_value", "pnl"],
      rows: [
        ["2026-06-10T00:00:00.000Z", "100.0", "0.0"],
        ["2026-06-10T01:00:00.000Z", "120.5", "20.5"],
        ["2026-06-10T02:00:00.000Z", "90.25", "-9.75"],
      ],
      history_omitted: 0,
    })
  })

  test("lists the newest 200 points oldest first and counts the older ones", async () => {
    const { fake, performance } = historyRig()
    fake.mainnet.account(ME.lower).setPortfolioPeriod("allTime", series(250))
    const { history, periods } = await performance({ period: "all_time" })

    expect(periods[0]?.points).toBe(250)
    expect(history?.rows).toHaveLength(200)
    expect(history?.history_omitted).toBe(50)
    expect(history?.rows[0]).toEqual([isoMs(BASE + 50 * HOUR), "1050.0", "50.5"])
    expect(history?.rows[199]).toEqual([isoMs(BASE + 249 * HOUR), "1249.0", "249.5"])
  })

  test("a period the venue did not return is not read and has no history", async () => {
    const { fake, performance } = historyRig()
    fake.mainnet.account(ME.lower).dropPortfolioPeriod("day")
    const result = await performance({ period: "day" })

    expect(result.periods).toEqual([expect.objectContaining({ period: "day", read: false, volume: null })])
    expect(result.history).toBeNull()
  })

  test("series whose times differ, or whose lengths do, are an unexpected answer, for the period read", async () => {
    const shifted = {
      ...DAY_SERIES,
      pnl: DAY_SERIES.pnl.map(([time, figure]): [number, string] => [time + SECOND, figure]),
    }
    const shorter = { ...DAY_SERIES, pnl: DAY_SERIES.pnl.slice(1) }
    for (const broken of [shifted, shorter]) {
      const { fake, call } = historyRig()
      fake.mainnet.account(ME.lower).setPortfolioPeriod("day", broken)
      const asked = await toolError(call("performance", { address: ME.shown, period: "day" }))
      const every = await toolError(call("performance", { address: ME.shown }))
      const other = await call("performance", { address: ME.shown, period: "week" })

      for (const error of [asked, every]) {
        expect(error.code).toBe("upstream_error")
        expect(error.message).toBe("Hyperliquid answered an unexpected account portfolio.")
      }
      expect(other.performance?.periods[0]).toMatchObject({ period: "week", read: true })
    }
  })

  test("times out of order are an unexpected answer", async () => {
    const { fake, call } = historyRig()
    fake.mainnet.account(ME.lower).setPortfolioPeriod("day", {
      accountValue: [...DAY_SERIES.accountValue].reverse(),
      pnl: [...DAY_SERIES.pnl].reverse(),
    })

    expect((await toolError(call("performance", { address: ME.shown, period: "day" }))).code).toBe("upstream_error")
  })

  test("a period name the tool does not offer is refused before any request", async () => {
    const { fake, call } = historyRig()
    const error = await toolError(call("performance", { address: ME.shown, period: "allTime" }))

    expect(error.code).toBe("invalid_argument")
    expect(fake.requests).toHaveLength(0)
  })
})
