import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME, populateDexs } from "./read.account.fixtures"
import { populateSpot } from "./read.fixtures"
import { BASE, HOUR, allRows, historyRig, isoMs } from "./read.history.fixtures"
import { bodiesOf, readPages } from "./read.paging.fixtures"
import { FAKE_NOW } from "./testing"

const WINDOW = { start: isoMs(BASE), end: isoMs(BASE + 24 * HOUR) }

function funded() {
  const rig = historyRig()
  rig.fake.mainnet
    .account(ME.lower)
    .addFundingPayment({ coin: "BTC", time: BASE + 1, usdc: "-1.25", size: "0.5", rate: "0.0000125", samples: 3 })
    .addFundingPayment({ coin: "ETH", time: BASE + HOUR, usdc: "0.75", size: "-2.0", rate: "-0.00002" })
    .addFundingPayment({ coin: "SOL", time: BASE + 2 * HOUR, usdc: "2.0", size: "-10.0", samples: null })
    .addFundingPayment({ coin: "SOL", time: BASE + 3 * HOUR, usdc: "-1.0", size: "-10.0" })
    .addFundingPayment({ coin: "BTC", time: BASE + 4 * HOUR, usdc: "-0.25", size: "0.5" })
  return rig
}

describe("payments", () => {
  test("a row is the venue's figures with the sign of the amount: negative is paid by the account", async () => {
    const { payments } = funded()
    const result = await payments(WINDOW)

    expect(result.columns).toEqual(["time", "coin", "amount", "size", "rate", "samples"])
    expect(result.rows).toEqual([
      ["2026-06-10T00:00:00.001Z", "BTC", "-1.25", "0.5", "0.0000125", 3],
      ["2026-06-10T01:00:00.000Z", "ETH", "0.75", "-2.0", "-0.00002", 1],
      ["2026-06-10T02:00:00.000Z", "SOL", "2.0", "-10.0", "0.0000125", null],
      ["2026-06-10T03:00:00.000Z", "SOL", "-1.0", "-10.0", "0.0000125", 1],
      ["2026-06-10T04:00:00.000Z", "BTC", "-0.25", "0.5", "0.0000125", 1],
    ])
    expect(result).toMatchObject({ network: "mainnet", address: ME.shown, newer: "end", next_cursor: null })
  })

  test("sums what the page paid and received exactly, and by coin, the largest absolute net first", async () => {
    const { payments } = funded()
    const { summary } = await payments(WINDOW)

    expect(summary).toEqual({
      payments: 5,
      net: "0.25",
      paid: "-2.5",
      received: "2.75",
      by_coin: [
        { coin: "BTC", net: "-1.5", payments: 2 },
        { coin: "SOL", net: "1", payments: 2 },
        { coin: "ETH", net: "0.75", payments: 1 },
      ],
      by_coin_omitted: 0,
    })
  })

  test("lists at most 20 coins in `by_coin` and counts the rest", async () => {
    const { fake, payments } = historyRig()
    const account = fake.mainnet.account(ME.lower)
    for (let index = 1; index <= 25; index++) {
      account.addFundingPayment({ coin: `C${index}`, time: BASE + index, usdc: `${index}.5` })
    }
    const { summary } = await payments(WINDOW)

    expect(summary?.by_coin).toHaveLength(20)
    expect(summary?.by_coin[0]).toEqual({ coin: "C25", net: "25.5", payments: 1 })
    expect(summary?.by_coin[19]?.coin).toBe("C6")
    expect(summary?.by_coin_omitted).toBe(5)
  })

  test("reads the 24 hours before now unless told, in one request", async () => {
    const { fake, payments } = historyRig()
    fake.mainnet
      .account(ME.lower)
      .addFundingPayment({ coin: "BTC", time: FAKE_NOW - 25 * HOUR, usdc: "-1.0" })
      .addFundingPayment({ coin: "BTC", time: FAKE_NOW - 23 * HOUR, usdc: "-2.0" })
    const result = await payments()

    expect(result.window).toEqual({ start: isoMs(FAKE_NOW - 24 * HOUR), end: isoMs(FAKE_NOW) })
    expect(result.rows.map((row) => row[2])).toEqual(["-2.0"])
    expect(fake.requests.map((request) => request.body)).toEqual([
      { type: "userFunding", user: ME.lower, startTime: FAKE_NOW - 24 * HOUR, endTime: FAKE_NOW },
    ])
  })

  test("with only `end`, the window is the 24 hours before it", async () => {
    const { payments } = funded()
    const result = await payments({ end: isoMs(BASE + 5 * HOUR) })

    expect(result.window).toEqual({ start: isoMs(BASE - 19 * HOUR), end: isoMs(BASE + 5 * HOUR) })
    expect(result.rows).toHaveLength(5)
  })

  test("pages forward, oldest first, `limit` rows a page", async () => {
    const { payments } = funded()
    const pages = await readPages(payments, { ...WINDOW, limit: 2 })

    expect(pages.map((page) => page.rows.length)).toEqual([2, 2, 1])
    expect(allRows(pages).map((row) => row[1])).toEqual(["BTC", "ETH", "SOL", "SOL", "BTC"])
    expect(pages.map((page) => page.summary?.payments)).toEqual([2, 2, 1])
  })

  test("`coin` keeps one perp's payments, of a builder dex too, and counts the rows scanned", async () => {
    const { fake, payments } = funded()
    populateDexs(fake)
    fake.mainnet.account(ME.lower).addFundingPayment({ coin: "xyz:GOLD", time: BASE + 5 * HOUR, usdc: "0.5" })
    const btc = await payments({ ...WINDOW, coin: "BTC" })
    const gold = await payments({ ...WINDOW, coin: "GOLD", dex: "xyz" })
    const every = await payments(WINDOW)

    expect(btc.rows.map((row) => row[1])).toEqual(["BTC", "BTC"])
    expect(btc.rows_scanned).toBe(6)
    expect(gold.rows.map((row) => row[1])).toEqual(["xyz:GOLD"])
    expect(every.rows.map((row) => row[1])).toContain("xyz:GOLD")
    expect(every.rows_scanned).toBeUndefined()
  })

  test("a spot pair is refused, since spot has no funding, and no payment is asked", async () => {
    const { fake, call } = historyRig()
    populateSpot(fake)
    for (const coin of ["@107", "PURR/USDC"]) {
      const error = await toolError(call("payments", { address: ME.shown, coin }))

      expect(error.code).toBe("invalid_argument")
      expect(error.message).toContain("spot pair has no funding payments")
    }
    expect(bodiesOf(fake, "userFunding")).toHaveLength(0)
  })

  test("an address the venue has never seen reads as empty with no summary, and `dex` without `coin` is refused", async () => {
    const { fake, payments, call } = historyRig()
    const result = await payments()
    const dex = await toolError(call("payments", { address: ME.shown, dex: "xyz" }))

    expect(result).toMatchObject({ rows: [], summary: null, page: null, newer: "end" })
    expect(dex.code).toBe("invalid_argument")
    expect(fake.requests).toHaveLength(1)
  })
})
