import { describe, expect, test } from "bun:test"
import { readRig } from "./read.fixtures"
import { HOUR, MINUTE, bodiesOf, iso, readPages, rowsOldestFirst } from "./read.paging.fixtures"

const START = Date.UTC(2026, 5, 10)
const END = Date.UTC(2026, 5, 12)
const ARGS = { coin: "BTC", interval: "1h", start: iso(START), end: iso(END), limit: 10 }

type Ask = { startTime: number; endTime: number }

function asked(fake: ReturnType<typeof readRig>["fake"]): Ask[] {
  return bodiesOf(fake, "candleSnapshot").map((body) => {
    const { startTime, endTime } = body.req as Ask
    return { startTime, endTime }
  })
}

describe("candles in a thin market", () => {
  test("a gap longer than a page is jumped with one more request, and every candle is read once through to the start", async () => {
    const { candles, fake } = readRig()
    fake.mainnet.market.setGap("BTC", START + 12 * HOUR, START + 12 * HOUR + 29 * HOUR)
    const pages = await readPages(candles, ARGS)
    const times = rowsOldestFirst(pages).map((row) => row[0])
    const existing = [...Array.from({ length: 12 }, (_, hour) => hour), ...Array.from({ length: 7 }, (_, i) => 42 + i)]

    expect(times).toEqual(existing.map((hour) => iso(START + hour * HOUR)))
    expect(pages.map((page) => [page.rows.length, page.older])).toEqual([
      [7, "more"],
      [10, "more"],
      [2, "start"],
    ])
    expect(asked(fake)).toEqual([
      { startTime: END - 10 * HOUR, endTime: END },
      { startTime: END - 20 * HOUR - 1, endTime: END - 10 * HOUR - 1 },
      { startTime: START, endTime: END - 10 * HOUR - 1 },
      { startTime: START, endTime: START + 2 * HOUR - 1 },
    ])
  })

  test("a page that is merely short, with fewer than `limit` rows, needs no second request", async () => {
    const { candles, fake } = readRig()
    fake.mainnet.market.setGap("BTC", END - 8 * HOUR, END - 3 * HOUR)
    const page = await candles(ARGS)

    expect(page.rows.map((row) => row[0])).toEqual([-10, -9, -2, -1, 0].map((hour) => iso(END + hour * HOUR)))
    expect(page.older).toBe("more")
    expect(asked(fake)).toHaveLength(1)
  })

  test("a page that is empty with the window reaching no further back asks nothing more", async () => {
    const { candles, fake } = readRig()
    fake.mainnet.market.setListed("BTC", Date.UTC(2026, 5, 15, 10, 30))
    const page = await candles({ ...ARGS, limit: 100 })

    expect(page).toMatchObject({ rows: [], older: "none", not_read: [], next_cursor: null, summary: null })
    expect(asked(fake)).toHaveLength(1)
  })

  test("an empty window inside the kept range ends none after exactly two requests: the page, then everything left", async () => {
    const { candles, fake } = readRig()
    fake.mainnet.market.setListed("BTC", Date.UTC(2026, 5, 15, 10, 30))
    const page = await candles({ ...ARGS, limit: 24 })

    expect(page).toMatchObject({ rows: [], page: null, older: "none", not_read: [], next_cursor: null })
    expect(asked(fake)).toEqual([
      { startTime: END - 24 * HOUR, endTime: END },
      { startTime: START, endTime: END },
    ])
  })

  test("a market listed after the window's start is read to its listing, then the second request finds nothing older: none", async () => {
    const { candles, fake } = readRig()
    fake.mainnet.market.setListed("BTC", Date.UTC(2026, 5, 15, 10, 30))
    const pages = await readPages(candles, { coin: "BTC", interval: "1h", start: "2026-06-01", limit: 24 })

    expect(pages.map((page) => [page.rows.length, page.older])).toEqual([
      [2, "more"],
      [0, "none"],
    ])
    expect(rowsOldestFirst(pages).map((row) => row[0])).toEqual(["2026-06-15T11:00:00Z", "2026-06-15T12:00:00Z"])
    expect(asked(fake)).toHaveLength(3)
  })

  test("a request that gives only the candle open at its start has no candle inside the page, so it is asked again, and that candle is read in the page that covers it", async () => {
    const { candles, fake } = readRig()
    fake.mainnet.market.setGap("BTC", START + 16 * HOUR, START + 20 * HOUR + 30 * MINUTE)
    const page = await candles({ ...ARGS, end: iso(START + 20 * HOUR + 30 * MINUTE), limit: 5 })
    const [first] = asked(fake)
    const raw = fake.mainnet.market.candles("BTC", "1h", first!.startTime, first!.endTime, fake.now)

    expect(raw.map((candle) => candle.t)).toEqual([START + 15 * HOUR])
    expect(page.rows.map((row) => row[0])).toEqual([11, 12, 13, 14, 15].map((hour) => iso(START + hour * HOUR)))
    expect(asked(fake)).toHaveLength(2)
  })
})

describe("the candle open at the start of a request", () => {
  const window = {
    coin: "BTC",
    interval: "1h",
    start: iso(START + 30 * MINUTE),
    end: iso(START + 12 * HOUR + 30 * MINUTE),
    limit: 5,
  }

  test("is given by the venue first, though it opened before the start, and is left to the page that covers its own time", async () => {
    const { candles, fake } = readRig()
    const first = await candles(window)
    const [request] = asked(fake)
    const raw = fake.mainnet.market.candles("BTC", "1h", request!.startTime, request!.endTime, fake.now)

    expect(raw[0]!.t).toBeLessThan(request!.startTime)
    expect(raw).toHaveLength(first.rows.length + 1)
    expect(first.rows[0]![0]).toBe(iso(START + 8 * HOUR))
  })

  test("pages that meet mid-candle give every candle once: none twice, none missing", async () => {
    const { candles, fake } = readRig()
    const pages = await readPages(candles, window)
    const times = rowsOldestFirst(pages).map((row) => row[0])

    expect(times).toEqual(Array.from({ length: 12 }, (_, i) => iso(START + (i + 1) * HOUR)))
    expect(pages.map((page) => page.rows.length)).toEqual([5, 5, 2])
    expect(asked(fake)).toHaveLength(3)
  })
})
