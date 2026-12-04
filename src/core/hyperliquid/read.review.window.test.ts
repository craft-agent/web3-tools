import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME } from "./read.account.fixtures"
import { BASE, DAY, isoMs } from "./read.history.fixtures"
import { bodiesOf } from "./read.paging.fixtures"
import { WINDOW, mixedRig } from "./read.review.fixtures"
import { FAKE_NOW } from "./testing"

const WEEK = 7 * DAY

describe("review's window", () => {
  test("ends now and starts 7 days before, by default, to the millisecond", async () => {
    const { fake, review } = mixedRig()
    const result = await review()

    expect(result.window).toEqual({ start: isoMs(FAKE_NOW - WEEK), end: isoMs(FAKE_NOW) })
    expect(bodiesOf(fake, "userFillsByTime")).toEqual([
      { type: "userFillsByTime", user: ME.lower, startTime: FAKE_NOW - WEEK, endTime: FAKE_NOW },
    ])
    expect(bodiesOf(fake, "userFunding")).toEqual([
      { type: "userFunding", user: ME.lower, startTime: FAKE_NOW - WEEK, endTime: FAKE_NOW },
    ])
    expect(result.totals.fills).toBe(9)
  })

  test("with only `end`, starts 7 days before it; with only `start`, ends now", async () => {
    const { review } = mixedRig()

    expect((await review({ end: isoMs(BASE + DAY) })).window).toEqual({
      start: isoMs(BASE + DAY - WEEK),
      end: isoMs(BASE + DAY),
    })
    expect((await review({ start: isoMs(BASE) })).window).toEqual({ start: isoMs(BASE), end: isoMs(FAKE_NOW) })
  })

  test("reads only the fills and the payments inside the window, both ends inclusive", async () => {
    const { review } = mixedRig()
    const result = await review({ start: isoMs(BASE + 2), end: isoMs(BASE + 4) })

    expect(result.coverage.fills).toMatchObject({ read: 3, from: isoMs(BASE + 2), to: isoMs(BASE + 4) })
    expect(result.coverage.payments).toMatchObject({ read: 0, from: null, to: null, complete: true })
    expect(result.markets.map((market) => [market.coin, market.fills])).toEqual([
      ["BTC", 2],
      ["ETH", 1],
    ])
  })

  test("a start after the end and an end in the future are refused before any request", async () => {
    const { fake, call } = mixedRig()
    const after = await toolError(call("review", { address: ME.shown, start: "2026-06-02", end: "2026-06-01" }))
    const future = await toolError(call("review", { address: ME.shown, end: isoMs(FAKE_NOW + 2 * DAY) }))

    expect(after.message).toContain("`start` is after `end`")
    expect(future.message).toContain("`end` is in the future")
    expect(fake.requests).toHaveLength(0)
  })
})

describe("review of one coin", () => {
  test("a perp by its name keeps its fills and its payments and names the venue's coin", async () => {
    const { fake, review } = mixedRig()
    const result = await review({ ...WINDOW, coin: "BTC" })

    expect(result.coin).toBe("BTC")
    expect(result.markets.map((market) => market.coin)).toEqual(["BTC"])
    expect(result.coverage).toMatchObject({ fills: { read: 3, complete: true }, payments: { read: 2, complete: true } })
    expect(result.totals).toMatchObject({ fills: 3, markets: 1, volume: "20850.1" })
    expect(fake.requests.map((request) => request.type)).toEqual(["metaAndAssetCtxs", "userFillsByTime", "userFunding"])
  })

  test("a spot pair by its index or by its tokens' names is one market of the venue's `@N` name, with no funding", async () => {
    const { review } = mixedRig()

    for (const coin of ["@107", "HYPE/USDC"]) {
      const result = await review({ ...WINDOW, coin })

      expect(result.coin).toBe("@107")
      expect(result.markets).toHaveLength(1)
      expect(result.markets[0]).toMatchObject({ coin: "@107", kind: "spot", fills: 2, funding: null })
      expect(result.coverage.fills).toMatchObject({ read: 2, complete: true })
    }
  })

  test("a spot pair's review asks for no funding: payments coverage and the funding total are null, and not_read says nothing of payments", async () => {
    const { fake, review } = mixedRig()
    const result = await review({ ...WINDOW, coin: "@107" })

    expect(result.coverage.payments).toBeNull()
    expect(result.totals.funding).toBeNull()
    expect(result.totals).toMatchObject({ fills: 2, markets: 1, volume: "424" })
    expect(result.not_read).toEqual([expect.stringContaining("newest 10000 fills")])
    expect(fake.requests.map((request) => request.type)).toEqual(["spotMetaAndAssetCtxs", "userFillsByTime"])
    expect(fake.requests.some((request) => request.type === "userFunding")).toBe(false)
  })

  test("a perp's review still has payments coverage and a funding total, even where none was read", async () => {
    const { fake, review } = mixedRig()
    const result = await review({ ...WINDOW, coin: "ETH" })

    expect(result.coverage.payments).toEqual({ read: 0, from: null, to: null, complete: true })
    expect(result.totals.funding).toEqual({ payments: 0, net: "0", paid: "0", received: "0" })
    expect(fake.requests.some((request) => request.type === "userFunding")).toBe(true)
  })

  test("a builder perp by its prefix, or by `dex` and its bare name", async () => {
    const { review } = mixedRig()

    for (const args of [{ coin: "xyz:GOLD" }, { coin: "GOLD", dex: "xyz" }]) {
      const result = await review({ ...WINDOW, ...args })

      expect(result.coin).toBe("xyz:GOLD")
      expect(result.markets.map((market) => [market.coin, market.fills, market.funding?.payments])).toEqual([
        ["xyz:GOLD", 2, 1],
      ])
    }
  })

  test("a coin the venue does not list is not_found, and `dex` without `coin` is refused, before any fills are asked", async () => {
    const { fake, call } = mixedRig()
    const unknown = await toolError(call("review", { address: ME.shown, coin: "NOPE" }))
    const dex = await toolError(call("review", { address: ME.shown, dex: "xyz" }))

    expect(unknown.code).toBe("not_found")
    expect(dex.code).toBe("invalid_argument")
    expect(fake.requests.some((request) => request.type === "userFillsByTime")).toBe(false)
    expect(fake.requests.some((request) => request.type === "userFunding")).toBe(false)
  })
})
