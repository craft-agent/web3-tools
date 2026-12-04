import { describe, expect, test } from "bun:test"
import { INTERVALS, INTERVAL_MS, KEPT_CANDLES, oldestKept } from "./read.candles.window"
import { HOUR, MINUTE, bodiesOf, iso, readPages, rowsOldestFirst } from "./read.paging.fixtures"
import { readRig } from "./read.fixtures"
import { FAKE_NOW } from "./testing"

const NEWEST_MINUTE = Math.floor(FAKE_NOW / MINUTE) * MINUTE
const OLDEST = FAKE_NOW - 5000 * MINUTE

function startTimes(fake: ReturnType<typeof readRig>["fake"]): number[] {
  return bodiesOf(fake, "candleSnapshot").map((body) => (body.req as { startTime: number }).startTime)
}

describe("the candles the venue keeps", () => {
  test("is the newest 5000 of an interval: the time before which little is kept is about 5000 intervals before now", () => {
    expect(KEPT_CANDLES).toBe(5000)
    expect(oldestKept("1m", FAKE_NOW)).toBe(FAKE_NOW - 5000 * MINUTE)
    expect(oldestKept("1d", FAKE_NOW)).toBe(FAKE_NOW - 5000 * 24 * HOUR)
  })

  test("has a length for every interval, ascending, a month being the longest a month can be", () => {
    const lengths = INTERVALS.map((interval) => INTERVAL_MS[interval])

    expect(lengths).toEqual([...lengths].sort((a, b) => a - b))
    expect(INTERVAL_MS["1M"]).toBe(31 * 24 * HOUR)
  })
})

describe("candles for a window that starts before the time the venue keeps candles from", () => {
  test("is asked for all the way: the kept 5000 come back, then the venue is asked over what is left and has nothing, so it ends cut", async () => {
    const { candles, fake } = readRig()
    const pages = await readPages(candles, { coin: "BTC", interval: "1m", start: "2026-06-01", limit: 500 })
    const times = rowsOldestFirst(pages).map((row) => row[0])

    expect(times).toHaveLength(5000)
    expect(times[0]).toBe(iso(Math.ceil(OLDEST / MINUTE) * MINUTE))
    expect(times.at(-1)).toBe(iso(NEWEST_MINUTE))
    expect(new Set(times).size).toBe(5000)
    expect(pages).toHaveLength(11)
    expect(pages.at(-1)).toMatchObject({ rows: [], page: null, older: "cut", next_cursor: null })
    expect(pages.slice(0, -1).every((page) => page.older === "more")).toBe(true)
    expect(bodiesOf(fake, "candleSnapshot")).toHaveLength(12)
    expect(Math.min(...startTimes(fake))).toBe(Date.UTC(2026, 5, 1))
  })

  test("says on every page what is known: candles before about the computed time cannot be read at this interval, and a longer one reaches further", async () => {
    const { candles } = readRig()
    const pages = await readPages(candles, { coin: "BTC", interval: "1m", start: "2026-06-01", limit: 500 })

    for (const page of pages) {
      expect(page.window.start).toBe("2026-06-01T00:00:00Z")
      expect(page.not_read).toEqual([
        `The window starts at 2026-06-01T00:00:00Z, but the venue keeps only the newest 5000 candles of an interval, so candles before about ${iso(OLDEST)} cannot be read at interval 1m. A longer interval reaches further back.`,
      ])
    }
  })

  test("a window wholly before that time is asked, and ends cut with the sentence: one request when it fits one page", async () => {
    const { candles, fake } = readRig()
    const page = await candles({ coin: "BTC", interval: "1m", start: "2026-05-31T23:00:00Z", end: "2026-06-01" })

    expect(page).toMatchObject({ rows: [], page: null, next_cursor: null, older: "cut", summary: null, forming: false })
    expect(page.not_read).toHaveLength(1)
    expect(page.not_read[0]).toContain("candles before about")
    expect(bodiesOf(fake, "candleSnapshot")).toHaveLength(1)
  })

  test("a wholly older window of more than a page asks twice: the page, then everything left", async () => {
    const { candles, fake } = readRig()
    const page = await candles({ coin: "BTC", interval: "1m", start: "2026-05-01", end: "2026-06-01" })

    expect(page).toMatchObject({ rows: [], older: "cut", next_cursor: null })
    expect(bodiesOf(fake, "candleSnapshot")).toHaveLength(2)
    expect(startTimes(fake)).toEqual([Date.UTC(2026, 5, 1) - 100 * MINUTE, Date.UTC(2026, 4, 1)])
  })

  test("returns the older candles the venue still has: a gap makes it keep some before the computed time", async () => {
    const { candles, fake } = readRig()
    fake.mainnet.market.setGap("BTC", NEWEST_MINUTE - 48 * HOUR, NEWEST_MINUTE - 24 * HOUR)
    const start = NEWEST_MINUTE - 90 * HOUR
    const pages = await readPages(candles, { coin: "BTC", interval: "1m", start: iso(start), limit: 500 })
    const times = rowsOldestFirst(pages).map((row) => row[0])

    expect(start).toBeLessThan(OLDEST)
    expect(times).toHaveLength(90 * 60 + 1 - (24 * 60 + 1))
    expect(times[0]).toBe(iso(start))
    expect(new Set(times).size).toBe(times.length)
    expect(pages.at(-1)).toMatchObject({ older: "start", next_cursor: null })
    expect(pages.every((page) => page.not_read.length === 1)).toBe(true)
  })

  test("a cursor whose window the kept range has since moved past is asked all the same, and ends cut", async () => {
    const { candles, fake } = readRig()
    const first = await candles({ coin: "BTC", interval: "1m", start: "2026-06-13", limit: 100 })
    fake.now += 4 * 24 * HOUR
    const second = await candles({ coin: "BTC", interval: "1m", start: "2026-06-13", cursor: first.next_cursor })

    expect(first.older).toBe("more")
    expect(second).toMatchObject({ rows: [], page: null, next_cursor: null, older: "cut" })
    expect(second.not_read).toHaveLength(1)
    expect(bodiesOf(fake, "candleSnapshot")).toHaveLength(3)
  })

  test("a window that starts inside what is kept has nothing to say, whatever the interval", async () => {
    const { candles } = readRig()

    for (const interval of ["1m", "1h", "1d", "1w", "1M"]) {
      const start = interval === "1m" ? iso(FAKE_NOW - 60 * MINUTE) : "2026-06-10"
      expect((await candles({ coin: "BTC", interval, start })).not_read).toEqual([])
    }
  })

  test("a longer interval reaches back to the same start without a note", async () => {
    const { candles } = readRig()
    const pages = await readPages(candles, { coin: "BTC", interval: "1h", start: "2026-06-01", limit: 500 })

    expect(pages).toHaveLength(1)
    expect(pages[0]).toMatchObject({ older: "start", not_read: [] })
    expect(pages[0]?.rows).toHaveLength(Math.floor((FAKE_NOW - Date.UTC(2026, 5, 1)) / HOUR) + 1)
  })
})
