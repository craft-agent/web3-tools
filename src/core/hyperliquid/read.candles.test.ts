import { describe, expect, test } from "bun:test"
import { FAKE_NOW } from "./testing"
import { HOUR, MINUTE, bodiesOf, iso, readPages, rowsOldestFirst } from "./read.paging.fixtures"
import { readRig } from "./read.fixtures"

const COLUMNS = ["time", "open", "high", "low", "close", "volume", "trades"]

function candle(openAt: number, figures: Partial<Record<"o" | "h" | "l" | "c" | "v", string>> & { n?: number } = {}) {
  return {
    t: openAt,
    T: openAt + HOUR - 1,
    s: "BTC",
    i: "1h",
    o: "100",
    h: "101",
    l: "99",
    c: "100.5",
    v: "1",
    n: 1,
    ...figures,
  }
}

describe("candles", () => {
  test("a page is the newest candles of the window, oldest first, as rows under named columns", async () => {
    const { candles } = readRig()
    const page = await candles({ coin: "BTC", interval: "1h", start: "2026-06-10", end: "2026-06-11", limit: 3 })

    expect(page).toMatchObject({
      network: "mainnet",
      coin: "BTC",
      kind: "perp",
      asset: 0,
      interval: "1h",
      columns: COLUMNS,
      window: { start: "2026-06-10T00:00:00Z", end: "2026-06-11T00:00:00Z" },
      page: { from: "2026-06-10T22:00:00Z", to: "2026-06-11T00:00:00Z" },
      forming: false,
      older: "more",
      not_read: [],
    })
    expect(page.rows.map((row) => row[0])).toEqual([
      "2026-06-10T22:00:00Z",
      "2026-06-10T23:00:00Z",
      "2026-06-11T00:00:00Z",
    ])
    expect(page.rows[0]).toEqual([
      "2026-06-10T22:00:00Z",
      expect.stringMatching(/^\d+\.\d$/),
      expect.stringMatching(/^\d+\.\d$/),
      expect.stringMatching(/^\d+\.\d$/),
      expect.stringMatching(/^\d+\.\d$/),
      expect.stringMatching(/^\d+\.\d$/),
      expect.any(Number),
    ])
    expect(page.next_cursor).toEqual(expect.any(String))
  })

  test("following next_cursor reads the whole window to its start, with no row twice and none missing", async () => {
    const { candles, fake } = readRig()
    const start = Date.UTC(2026, 5, 10)
    const end = Date.UTC(2026, 5, 12)
    const pages = await readPages(candles, {
      coin: "BTC",
      interval: "1h",
      start: iso(start),
      end: iso(end),
      limit: 10,
    })
    const times = rowsOldestFirst(pages).map((row) => row[0])

    expect(times).toEqual(Array.from({ length: 49 }, (_, hour) => iso(start + hour * HOUR)))
    expect(pages.map((page) => page.rows.length)).toEqual([10, 10, 10, 10, 9])
    expect(pages.map((page) => page.older)).toEqual(["more", "more", "more", "more", "start"])
    expect(pages.at(-1)).toMatchObject({ next_cursor: null, page: { from: iso(start) }, not_read: [] })
    expect(bodiesOf(fake, "candleSnapshot")).toHaveLength(pages.length)
  })

  test("each page is one candleSnapshot request from `limit` intervals before its end, never before the start, and the candle that makes it one too many goes to the next page", async () => {
    const { candles, fake } = readRig()
    const end = Date.UTC(2026, 5, 12)
    const start = end - 30 * HOUR
    await readPages(candles, { coin: "BTC", interval: "1h", start: iso(start), end: iso(end), limit: 12 })
    const asked = bodiesOf(fake, "candleSnapshot").map((body) => body.req)

    expect(asked[0]).toEqual({ coin: "BTC", interval: "1h", startTime: end - 12 * HOUR, endTime: end })
    expect(asked[1]).toEqual({
      coin: "BTC",
      interval: "1h",
      startTime: end - 23 * HOUR - 1,
      endTime: end - 11 * HOUR - 1,
    })
    expect(asked).toHaveLength(3)
    expect(asked[2]).toEqual({ coin: "BTC", interval: "1h", startTime: start, endTime: end - 23 * HOUR - 2 })
  })

  test("with no window the page is the newest `limit` candles up to now, and the last one is still forming", async () => {
    const { candles, fake } = readRig()
    const page = await candles({ coin: "BTC", interval: "1h" })

    expect(page).toMatchObject({
      window: { start: iso(FAKE_NOW - 100 * HOUR), end: iso(FAKE_NOW) },
      page: { to: "2026-06-15T12:00:00Z" },
      forming: true,
      older: "start",
      next_cursor: null,
      not_read: [],
    })
    expect(page.rows).toHaveLength(100)
    expect(bodiesOf(fake, "candleSnapshot")).toEqual([
      {
        type: "candleSnapshot",
        req: { coin: "BTC", interval: "1h", startTime: FAKE_NOW - 100 * HOUR, endTime: FAKE_NOW },
      },
    ])
  })

  test("a page that ends in the past has no forming candle, and one ending now has", async () => {
    const { candles } = readRig()

    expect((await candles({ coin: "BTC", interval: "1h", end: "2026-06-15T12:30:00Z", limit: 2 })).forming).toBe(true)
    expect((await candles({ coin: "BTC", interval: "1h", end: "2026-06-15T11:59:59Z", limit: 2 })).forming).toBe(false)
    expect((await candles({ coin: "BTC", interval: "1h", end: "2026-06-14", limit: 2 })).forming).toBe(false)
  })

  test("the clock is the tool's own: a later one reaches later candles", async () => {
    const { candles, fake } = readRig()
    fake.now += 3 * HOUR
    const page = await candles({ coin: "BTC", interval: "1h", limit: 5 })

    expect(page.page?.to).toBe("2026-06-15T15:00:00Z")
    expect(page.forming).toBe(true)
  })

  test("an end at most one interval ahead of now is read as it is", async () => {
    const { candles } = readRig()
    const page = await candles({ coin: "BTC", interval: "1h", end: iso(FAKE_NOW + 30 * MINUTE), limit: 2 })

    expect(page.window.end).toBe(iso(FAKE_NOW + 30 * MINUTE))
    expect(page.forming).toBe(true)
  })

  test("a month is read from the calendar, and its pages lose and repeat no month though months differ in length", async () => {
    const { candles } = readRig()
    const recent = await candles({ coin: "BTC", interval: "1M", end: "2026-06-15", limit: 3 })
    const pages = await readPages(candles, {
      coin: "BTC",
      interval: "1M",
      start: "2025-01-01",
      end: "2026-06-15",
      limit: 5,
    })

    expect(recent.rows.map((row) => row[0])).toEqual([
      "2026-04-01T00:00:00Z",
      "2026-05-01T00:00:00Z",
      "2026-06-01T00:00:00Z",
    ])
    expect(recent.older).toBe("start")
    expect(rowsOldestFirst(pages).map((row) => row[0])).toEqual(
      Array.from({ length: 18 }, (_, month) => iso(Date.UTC(2025, month, 1))),
    )
    expect(pages.at(-1)?.older).toBe("start")
  })

  test("the summary is exact over the page's rows, with the venue's own figures for the prices", async () => {
    const { fake, candles } = readRig()
    const end = Date.UTC(2026, 5, 15)
    fake.inject("mainnet", "candleSnapshot", {
      json: [
        candle(end - 3 * HOUR, { o: "100.10", h: "101.5", l: "99.9", c: "100.5", v: "10.25", n: 5 }),
        candle(end - 2 * HOUR, { o: "100.5", h: "103", l: "100.4", c: "102.75", v: "20.5", n: 7 }),
        candle(end - 1 * HOUR, { o: "102.75", h: "102.9", l: "98.25", c: "99.05", v: "0.125", n: 1 }),
      ],
    })
    const page = await candles({ coin: "BTC", interval: "1h", end: iso(end), limit: 3 })

    expect(page.rows).toEqual([
      ["2026-06-14T21:00:00Z", "100.10", "101.5", "99.9", "100.5", "10.25", 5],
      ["2026-06-14T22:00:00Z", "100.5", "103", "100.4", "102.75", "20.5", 7],
      ["2026-06-14T23:00:00Z", "102.75", "102.9", "98.25", "99.05", "0.125", 1],
    ])
    expect(page.summary).toEqual({
      open: "100.10",
      close: "99.05",
      high: "103",
      low: "98.25",
      volume: "30.875",
      trades: 13,
      change_pct: "-1.05",
    })
  })

  test("a first open of 0 has no change, and an empty page has no summary", async () => {
    const { fake, candles } = readRig()
    const end = Date.UTC(2026, 5, 15)
    fake.inject("mainnet", "candleSnapshot", { json: [candle(end - HOUR, { o: "0", c: "1" })] }, { once: true })

    expect((await candles({ coin: "BTC", interval: "1h", end: iso(end), limit: 1 })).summary).toMatchObject({
      open: "0",
      change_pct: null,
    })
    fake.inject("mainnet", "candleSnapshot", { json: [] })
    expect((await candles({ coin: "BTC", interval: "1h", end: iso(end), limit: 1 })).summary).toBeNull()
  })

  test("a candle the venue gives outside the page's bounds is left to the page that covers it", async () => {
    const { fake, candles } = readRig()
    const end = Date.UTC(2026, 5, 15)
    fake.inject("mainnet", "candleSnapshot", {
      json: [candle(end - 3 * HOUR), candle(end - 2 * HOUR), candle(end - HOUR), candle(end), candle(end + HOUR)],
    })
    const page = await candles({ coin: "BTC", interval: "1h", end: iso(end), limit: 2 })

    expect(page.rows.map((row) => row[0])).toEqual([iso(end - HOUR), iso(end)])
    expect(page.next_cursor).not.toBeNull()
  })

  test("a spot pair is read by its venue name, and a builder perp by its prefix", async () => {
    const { fake, candles } = readRig()
    fake.mainnet.addToken({ name: "HYPE", index: 150 }).addPair({ base: "HYPE", quote: "USDC", index: 107 })
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })
    const spot = await candles({ coin: "HYPE/USDC", interval: "1d", limit: 2 })
    const builder = await candles({ coin: "GOLD", dex: "xyz", interval: "1d", limit: 2 })

    expect(spot).toMatchObject({ kind: "spot", coin: "@107", pair: "HYPE/USDC" })
    expect(builder).toMatchObject({ kind: "perp", coin: "xyz:GOLD", dex: { index: 1, name: "xyz" } })
    expect(bodiesOf(fake, "candleSnapshot").map((body) => (body.req as { coin: string }).coin)).toEqual([
      "@107",
      "xyz:GOLD",
    ])
    expect(spot.rows).toHaveLength(2)
  })
})
