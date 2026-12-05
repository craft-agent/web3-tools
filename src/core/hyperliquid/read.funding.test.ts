import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { populateSpot, readRig } from "./read.fixtures"
import { HOUR, bodiesOf, iso, readPages, rowsOldestFirst } from "./read.paging.fixtures"
import { FAKE_NOW } from "./testing"

const COLUMNS = ["time", "rate", "premium"]
const HOUR_OFFSET_MS = 3

/** An hourly row the way the venue gives it: a few milliseconds after the hour. */
function row(hourAt: number, rate: string, premium = "0.0001") {
  return { coin: "BTC", fundingRate: rate, premium, time: hourAt + HOUR_OFFSET_MS }
}

describe("funding", () => {
  test("a page is the newest hourly rows of the window, oldest first, under named columns", async () => {
    const { funding } = readRig()
    const page = await funding({ coin: "BTC", start: "2026-06-10", end: "2026-06-11", limit: 3 })

    expect(page).toMatchObject({
      network: "mainnet",
      coin: "BTC",
      kind: "perp",
      asset: 0,
      columns: COLUMNS,
      window: { start: "2026-06-10T00:00:00Z", end: "2026-06-11T00:00:00Z" },
      page: { from: "2026-06-10T21:00:00Z", to: "2026-06-10T23:00:00Z" },
      older: "more",
      not_read: [],
    })
    expect(page.rows.map((found) => found[0])).toEqual([
      "2026-06-10T21:00:00Z",
      "2026-06-10T22:00:00Z",
      "2026-06-10T23:00:00Z",
    ])
    expect(page.rows[0]).toEqual([
      "2026-06-10T21:00:00Z",
      expect.stringMatching(/^-?\d+\.\d{8}$/),
      expect.stringMatching(/^-?\d+\.\d{8}$/),
    ])
    expect(page.next_cursor).toEqual(expect.any(String))
  })

  test("pages back to the listing, then says that the market had nothing older", async () => {
    const { funding, fake } = readRig()
    fake.mainnet.market.setListed("BTC", Date.UTC(2026, 5, 10, 5, 30))
    const pages = await readPages(funding, { coin: "BTC", start: "2026-06-01", end: "2026-06-12", limit: 100 })

    expect(pages.map((page) => [page.rows.length, page.older])).toEqual([
      [42, "more"],
      [0, "none"],
    ])
    expect(pages.at(-1)).toMatchObject({ page: null, next_cursor: null, summary: null, not_read: [] })
    const hours = rowsOldestFirst(pages).map((found) => Date.parse(String(found[0])) / HOUR)
    expect(hours[0]).toBe(Date.UTC(2026, 5, 10, 6) / HOUR)
    expect(hours.every((hour, index) => index === 0 || hour === hours[index - 1]! + 1)).toBe(true)
    expect(hours.at(-1)).toBe(Date.UTC(2026, 5, 11, 23) / HOUR)
  })

  test("reads a window of months in pages of 500 with every hour once, and never fills the venue's cap", async () => {
    const { funding, fake } = readRig()
    const start = Date.UTC(2026, 0, 1)
    const pages = await readPages(funding, { coin: "BTC", start: iso(start), limit: 500 })
    const hours = rowsOldestFirst(pages).map((found) => Date.parse(String(found[0])) / HOUR)
    const asked = bodiesOf(fake, "fundingHistory") as { startTime: number; endTime: number }[]

    expect(hours).toHaveLength(165 * 24 + 13)
    expect(hours.every((hour, index) => hour === start / HOUR + index)).toBe(true)
    expect(pages.every((page) => page.rows.length <= 500 && page.not_read.length === 0)).toBe(true)
    expect(pages.at(-1)?.older).toBe("start")
    expect(asked.every((body) => body.endTime - body.startTime <= 499 * HOUR)).toBe(true)
    expect(asked.length).toBe(pages.length)
  })

  test("each page is one request from `limit` hours before its end, never before the start", async () => {
    const { funding, fake } = readRig()
    const end = Date.UTC(2026, 5, 11)
    const start = end - 30 * HOUR
    await readPages(funding, { coin: "BTC", start: iso(start), end: iso(end), limit: 12 })

    expect(bodiesOf(fake, "fundingHistory")).toEqual([
      { type: "fundingHistory", coin: "BTC", startTime: end - 12 * HOUR, endTime: end },
      { type: "fundingHistory", coin: "BTC", startTime: end - 24 * HOUR - 1, endTime: end - 12 * HOUR - 1 },
      { type: "fundingHistory", coin: "BTC", startTime: start, endTime: end - 24 * HOUR - 2 },
    ])
  })

  test("a page of 500 asks for 499 hours, so the 500 rows the venue answers with are never exceeded", async () => {
    const { funding, fake } = readRig()
    const end = Date.UTC(2026, 5, 15)
    const page = await funding({ coin: "BTC", start: "2026-01-01", end: iso(end), limit: 500 })
    const [asked] = bodiesOf(fake, "fundingHistory")

    expect(asked).toMatchObject({ startTime: end - 499 * HOUR, endTime: end })
    expect(page.rows).toHaveLength(499)
    expect(page.not_read).toEqual([])
  })

  test("a window of exactly one page, aligned to the hour, is one request with every row", async () => {
    const { funding, fake } = readRig()
    const page = await funding({ coin: "BTC", start: "2026-06-10", end: "2026-06-11", limit: 24 })

    expect(page.rows).toHaveLength(24)
    expect(page).toMatchObject({ older: "start", next_cursor: null })
    expect(bodiesOf(fake, "fundingHistory")).toHaveLength(1)
  })

  test("with no window the page is the newest `limit` hours up to now", async () => {
    const { funding, fake } = readRig()
    const page = await funding({ coin: "BTC", limit: 10 })

    expect(page).toMatchObject({
      window: { start: iso(FAKE_NOW - 10 * HOUR), end: iso(FAKE_NOW) },
      page: { to: "2026-06-15T12:00:00Z" },
      older: "start",
      next_cursor: null,
    })
    expect(page.rows).toHaveLength(10)
    expect(bodiesOf(fake, "fundingHistory")[0]).toMatchObject({ startTime: FAKE_NOW - 10 * HOUR, endTime: FAKE_NOW })
  })

  test("a builder perp is read by its prefix or by `dex`, and a rows's coin is the venue's name for it", async () => {
    const { funding, fake } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })
    const prefixed = await funding({ coin: "xyz:GOLD", limit: 4 })
    const withDex = await funding({ coin: "GOLD", dex: "xyz", limit: 4 })

    expect(prefixed).toEqual(withDex)
    expect(prefixed).toMatchObject({ coin: "xyz:GOLD", dex: { index: 1, name: "xyz" }, delisted: false })
    expect(prefixed.rows).toHaveLength(4)
    expect(bodiesOf(fake, "fundingHistory")[0]).toMatchObject({ coin: "xyz:GOLD" })
  })

  test("a spot pair is refused, however it is named, before anything about funding is asked", async () => {
    const { fake, call } = readRig()
    populateSpot(fake)

    for (const coin of ["@107", "PURR/USDC", "HYPE/USDC"]) {
      const error = await toolError(call("funding", { coin }))

      expect(error.code).toBe("invalid_argument")
      expect(error.message).toContain("spot pair has no funding")
    }
    expect(bodiesOf(fake, "fundingHistory")).toEqual([])
  })

  test("a perp that is not listed is not_found before the venue is asked", async () => {
    const { fake, call } = readRig()

    expect((await toolError(call("funding", { coin: "NOPE" }))).code).toBe("not_found")
    expect(bodiesOf(fake, "fundingHistory")).toEqual([])
  })
})

describe("the funding summary", () => {
  const START = Date.UTC(2026, 5, 10)

  test("is exact: the mean to 10 digits, the annualized mean, the share of positive hours, the latest row and the sum", async () => {
    const { fake, funding } = readRig()
    fake.inject("mainnet", "fundingHistory", {
      json: [
        row(START, "0.0000125"),
        row(START + HOUR, "-0.00000625"),
        row(START + 2 * HOUR, "0.00001"),
        row(START + 3 * HOUR, "0"),
      ],
    })
    const page = await funding({ coin: "BTC", start: iso(START), end: iso(START + 4 * HOUR), limit: 10 })

    expect(page.rows).toEqual([
      ["2026-06-10T00:00:00Z", "0.0000125", "0.0001"],
      ["2026-06-10T01:00:00Z", "-0.00000625", "0.0001"],
      ["2026-06-10T02:00:00Z", "0.00001", "0.0001"],
      ["2026-06-10T03:00:00Z", "0", "0.0001"],
    ])
    expect(page.summary).toEqual({
      hours: 4,
      mean_rate: "0.0000040625",
      mean_apr_pct: "3.56",
      positive_share_pct: "50",
      latest: { time: "2026-06-10T03:00:00Z", rate: "0" },
      sum_rate: "0.00001625",
    })
  })

  test("rounds the mean to 10 digits and a share to 2, half away from zero", async () => {
    const { fake, funding } = readRig()
    fake.inject("mainnet", "fundingHistory", {
      json: [row(START, "0.00000001"), row(START + HOUR, "0.00000001"), row(START + 2 * HOUR, "-0.00000003")],
    })
    const page = await funding({ coin: "BTC", start: iso(START), end: iso(START + 3 * HOUR), limit: 10 })

    expect(page.summary).toMatchObject({
      hours: 3,
      mean_rate: "-0.0000000033",
      positive_share_pct: "66.67",
      sum_rate: "-0.00000001",
    })
  })

  test("a row outside the page's bounds is not the page's", async () => {
    const { fake, funding } = readRig()
    fake.inject("mainnet", "fundingHistory", {
      json: [row(START - HOUR, "0.5"), row(START, "0.1"), row(START + HOUR, "0.3"), row(START + 9 * HOUR, "0.9")],
    })
    const page = await funding({ coin: "BTC", start: iso(START), end: iso(START + 2 * HOUR), limit: 10 })

    expect(page.rows.map((found) => found[1])).toEqual(["0.1", "0.3"])
    expect(page.summary).toMatchObject({ hours: 2, sum_rate: "0.4", mean_rate: "0.2" })
  })

  test("an empty page has no summary", async () => {
    const { fake, funding } = readRig()
    fake.inject("mainnet", "fundingHistory", { json: [] })

    expect((await funding({ coin: "BTC", limit: 10 })).summary).toBeNull()
  })
})

describe("funding when the venue's cap could hide rows", () => {
  const START = Date.UTC(2026, 3, 1)

  test("a response of 500 that stops short of the page's end is said in not_read, not presented as whole", async () => {
    const { fake, funding } = readRig()
    const dense = Array.from({ length: 500 }, (_, index) => row(START + index * (HOUR / 2), "0.00001"))
    fake.inject("mainnet", "fundingHistory", { json: dense })
    const end = START + 499 * HOUR
    const page = await funding({ coin: "BTC", start: iso(START), end: iso(end), limit: 500 })

    expect(page.rows).toHaveLength(500)
    expect(page.not_read).toHaveLength(1)
    expect(page.not_read[0]).toContain("at most 500 funding rows")
    expect(page.not_read[0]).toContain(iso(dense.at(-1)!.time))
    expect(page.not_read[0]).toContain(iso(end))
  })

  test("a response of 500 that reaches the page's end is whole", async () => {
    const { fake, funding } = readRig()
    const full = Array.from({ length: 500 }, (_, index) => ({
      ...row(START + index * HOUR, "0.00001"),
      time: START + index * HOUR,
    }))
    fake.inject("mainnet", "fundingHistory", { json: full })
    const page = await funding({ coin: "BTC", start: iso(START), end: iso(START + 499 * HOUR), limit: 500 })

    expect(page.rows).toHaveLength(500)
    expect(page.not_read).toEqual([])
  })
})
