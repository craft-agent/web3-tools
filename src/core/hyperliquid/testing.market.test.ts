import { describe, expect, test } from "bun:test"
import { FAKE_NOW, FakeVenue, type FakeBookLevel, type FakeCandle, type FakeFundingRow } from "./testing"

const HOST = "api.hyperliquid.xyz"
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const LISTED = Date.UTC(2026, 0, 1)

function post(fake: FakeVenue, body: unknown): Promise<Response> {
  return fake.fetch(`https://${HOST}/info`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function book(fake: FakeVenue, body: Record<string, unknown>) {
  const response = await post(fake, { type: "l2Book", ...body })
  return {
    status: response.status,
    json: (await response.json()) as { coin: string; time: number; levels: FakeBookLevel[][] },
  }
}

async function candles(fake: FakeVenue, interval: string, startTime: number, endTime: number, coin = "BTC") {
  const response = await post(fake, { type: "candleSnapshot", req: { coin, interval, startTime, endTime } })
  return { status: response.status, json: (response.ok ? await response.json() : null) as FakeCandle[] | null }
}

async function funding(fake: FakeVenue, body: Record<string, unknown>) {
  const response = await post(fake, { type: "fundingHistory", ...body })
  return { status: response.status, json: (await response.json()) as FakeFundingRow[] | null }
}

describe("FakeVenue answers l2Book", () => {
  test("a default book of 20 levels a side, best first, taken at the fake's clock", async () => {
    const { json } = await book(new FakeVenue(), { coin: "BTC" })
    const [bids, asks] = json.levels

    expect(json).toMatchObject({ coin: "BTC", time: FAKE_NOW })
    expect(bids).toHaveLength(20)
    expect(asks).toHaveLength(20)
    expect(Number(bids![0]!.px)).toBeLessThan(Number(asks![0]!.px))
    expect(Number(bids![1]!.px)).toBeLessThan(Number(bids![0]!.px))
    expect(Number(asks![1]!.px)).toBeGreaterThan(Number(asks![0]!.px))
  })

  test("a book a test sets, cut to 20 levels a side, and an empty side when none is given", async () => {
    const fake = new FakeVenue()
    const many = Array.from({ length: 25 }, (_, i) => ({ px: String(100 - i), sz: "1", n: 1 }))
    fake.mainnet.market.setBook("BTC", { bids: many }).setBook("ETH", { asks: [{ px: "5", sz: "2", n: 3 }] })

    expect((await book(fake, { coin: "BTC" })).json.levels.map((side) => side.length)).toEqual([20, 0])
    expect((await book(fake, { coin: "ETH" })).json.levels).toEqual([[], [{ px: "5", sz: "2", n: 3 }]])
  })

  test("an empty book for a delisted market, and a book for a spot pair and a builder perp by their venue names", async () => {
    const fake = new FakeVenue()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD", { name: "OLD", delisted: true }] })
    fake.mainnet.addToken({ name: "HYPE", index: 150 }).addPair({ base: "HYPE", quote: "USDC", index: 107 })

    expect((await book(fake, { coin: "xyz:OLD" })).json.levels).toEqual([[], []])
    expect((await book(fake, { coin: "xyz:GOLD" })).json.levels[0]).toHaveLength(20)
    expect((await book(fake, { coin: "@107" })).json.levels[1]).toHaveLength(20)
  })

  test("500 with null for an unknown coin, and for merging to figures outside 2 to 5", async () => {
    const fake = new FakeVenue()

    for (const body of [
      { coin: "NOPE" },
      { coin: "BTC", nSigFigs: 1 },
      { coin: "BTC", nSigFigs: 6 },
      { coin: "BTC", nSigFigs: 2.5 },
    ]) {
      expect(await book(fake, body)).toEqual({ status: 500, json: null as never })
    }
    for (const nSigFigs of [2, 3, 4, 5, null]) expect((await book(fake, { coin: "BTC", nSigFigs })).status).toBe(200)
  })

  test("422 without a coin, or with one that is no text", async () => {
    const fake = new FakeVenue()

    expect((await post(fake, { type: "l2Book" })).status).toBe(422)
    expect((await post(fake, { type: "l2Book", coin: 5 })).status).toBe(422)
  })
})

describe("FakeVenue answers candleSnapshot", () => {
  test("candles that opened inside the window, oldest first, aligned to their interval, of the coin and interval asked, and first the one that was open at the start", async () => {
    const { json } = await candles(new FakeVenue(), "1h", Date.UTC(2026, 5, 15, 3, 30), Date.UTC(2026, 5, 15, 8))

    expect(json!.map((candle) => candle.t)).toEqual([3, 4, 5, 6, 7, 8].map((hour) => Date.UTC(2026, 5, 15, hour)))
    expect(json!.every((candle) => candle.t % HOUR === 0 && candle.T === candle.t + HOUR - 1)).toBe(true)
    expect(json!.every((candle) => candle.s === "BTC" && candle.i === "1h")).toBe(true)
    expect(json![0]).toMatchObject({ o: expect.stringMatching(/^\d+\.\d$/), n: expect.any(Number) })
  })

  test("includes the candle open at the start only when the start is inside it, never one that closed before it", async () => {
    const fake = new FakeVenue()
    const noon = Date.UTC(2026, 5, 14, 12)
    const times = async (start: number) =>
      (await candles(fake, "1h", start, noon + 2 * HOUR)).json!.map((candle) => (candle.t - noon) / HOUR)

    expect(await times(noon + 30 * MINUTE)).toEqual([0, 1, 2])
    expect(await times(noon)).toEqual([0, 1, 2])
    expect(await times(noon - 1)).toEqual([-1, 0, 1, 2])
  })

  test("a gap has no candle, and the newest 5000 are counted among the ones that exist", async () => {
    const fake = new FakeVenue()
    const newest = Math.floor(FAKE_NOW / MINUTE) * MINUTE
    fake.mainnet.market.setGap("BTC", newest - 2 * DAY, newest - DAY)
    const { json } = await candles(fake, "1m", LISTED, FAKE_NOW)
    const times = json!.map((candle) => candle.t)

    expect(json).toHaveLength(5000)
    expect(times.some((t) => t >= newest - 2 * DAY && t <= newest - DAY)).toBe(false)
    expect(times[0]).toBe(newest - 4999 * MINUTE - (DAY / MINUTE + 1) * MINUTE)
  })

  test("is deterministic, and differs between coins", async () => {
    const fake = new FakeVenue()
    const window = [Date.UTC(2026, 5, 10), Date.UTC(2026, 5, 11)] as const
    const first = (await candles(fake, "1h", ...window)).json
    const again = (await candles(fake, "1h", ...window)).json
    const other = (await candles(fake, "1h", ...window, "ETH")).json

    expect(again).toEqual(first)
    expect(other!.map((candle) => candle.o)).not.toEqual(first!.map((candle) => candle.o))
  })

  test("the candle that is still forming comes last: it opened before the clock and closes after it", async () => {
    const fake = new FakeVenue()
    const { json } = await candles(fake, "1m", FAKE_NOW - 5 * MINUTE, FAKE_NOW)
    const last = json!.at(-1)!

    expect(json).toHaveLength(6)
    expect(last.t).toBe(Math.floor(FAKE_NOW / MINUTE) * MINUTE)
    expect(last.T).toBeGreaterThan(FAKE_NOW)
    expect(json!.slice(0, -1).every((candle) => candle.T < FAKE_NOW)).toBe(true)
  })

  test("keeps only the newest 5000 candles of an interval, as the venue does", async () => {
    const fake = new FakeVenue()
    const newest = Math.floor(FAKE_NOW / MINUTE) * MINUTE
    const { json } = await candles(fake, "1m", LISTED, FAKE_NOW)
    const wholly = await candles(fake, "1m", newest - 6000 * MINUTE, newest - 5000 * MINUTE)

    expect(json).toHaveLength(5000)
    expect(json![0]!.t).toBe(newest - 4999 * MINUTE)
    expect(json!.at(-1)!.t).toBe(newest)
    expect(wholly.json).toEqual([])
  })

  test("nothing before the market was listed, and a window before it is empty", async () => {
    const fake = new FakeVenue()
    fake.mainnet.market.setListed("BTC", Date.UTC(2026, 5, 14, 12, 30))
    const { json } = await candles(fake, "1h", Date.UTC(2026, 5, 14), Date.UTC(2026, 5, 14, 14))

    expect(json!.map((candle) => candle.t)).toEqual([13, 14].map((hour) => Date.UTC(2026, 5, 14, hour)))
    expect((await candles(fake, "1h", Date.UTC(2026, 5, 1), Date.UTC(2026, 5, 2))).json).toEqual([])
  })

  test("a month is read from the calendar, and each candle closes just before the next month", async () => {
    const { json } = await candles(new FakeVenue(), "1M", Date.UTC(2026, 1, 1), Date.UTC(2026, 4, 1))

    expect(json!.map((candle) => candle.t)).toEqual([1, 2, 3, 4].map((month) => Date.UTC(2026, month, 1)))
    expect(json!.map((candle) => candle.T)).toEqual([2, 3, 4, 5].map((month) => Date.UTC(2026, month, 1) - 1))
  })

  test("a later clock brings later candles", async () => {
    const fake = new FakeVenue()
    const before = (await candles(fake, "1d", Date.UTC(2026, 5, 1), Date.UTC(2026, 6, 30))).json!
    fake.now += 2 * DAY
    const after = (await candles(fake, "1d", Date.UTC(2026, 5, 1), Date.UTC(2026, 6, 30))).json!

    expect(after.length - before.length).toBe(2)
  })

  test("500 with null for an unknown coin and for a start after the end, 422 for an interval it does not serve", async () => {
    const fake = new FakeVenue()

    for (const answer of [
      await candles(fake, "1h", 1, 2, "NOPE"),
      await candles(fake, "1h", Date.UTC(2026, 5, 2), Date.UTC(2026, 5, 1)),
    ]) {
      expect([answer.status, answer.json]).toEqual([500, null])
    }
    expect((await candles(fake, "2m", 1, 2)).status).toBe(422)
    expect((await post(fake, { type: "candleSnapshot", req: { coin: "BTC", interval: "1h" } })).status).toBe(422)
    expect((await post(fake, { type: "candleSnapshot" })).status).toBe(422)
  })
})

describe("FakeVenue answers fundingHistory", () => {
  test("hourly rows a few milliseconds after the hour, oldest first, with both bounds inclusive", async () => {
    const start = Date.UTC(2026, 5, 15, 3)
    const { json } = await funding(new FakeVenue(), { coin: "BTC", startTime: start, endTime: start + 4 * HOUR + 20 })

    expect(json!.map((row) => Math.floor(row.time / HOUR))).toEqual(
      [3, 4, 5, 6, 7].map((hour) => Date.UTC(2026, 5, 15, hour) / HOUR),
    )
    expect(json!.every((row) => row.time % HOUR >= 1 && row.time % HOUR <= 7 && row.coin === "BTC")).toBe(true)
    expect(json![0]).toMatchObject({
      fundingRate: expect.stringMatching(/^-?\d+\.\d{8}$/),
      premium: expect.any(String),
    })
  })

  test("nothing before the listing and nothing after the clock", async () => {
    const fake = new FakeVenue()
    fake.mainnet.market.setListed("BTC", Date.UTC(2026, 5, 15, 10, 30))
    const { json } = await funding(fake, {
      coin: "BTC",
      startTime: Date.UTC(2026, 5, 15),
      endTime: Date.UTC(2026, 6, 1),
    })

    expect(json!.map((row) => Math.floor(row.time / HOUR) * HOUR)).toEqual(
      [11, 12].map((hour) => Date.UTC(2026, 5, 15, hour)),
    )
  })

  test("answers at most 500 rows, filled from the start of the window", async () => {
    const fake = new FakeVenue()
    const { json } = await funding(fake, { coin: "BTC", startTime: LISTED, endTime: FAKE_NOW })

    expect(json).toHaveLength(500)
    expect(Math.floor(json![0]!.time / HOUR) * HOUR).toBe(LISTED)
    expect(Math.floor(json!.at(-1)!.time / HOUR) * HOUR).toBe(LISTED + 499 * HOUR)
  })

  test("a builder perp has history, a spot pair and an unknown coin are 500 with null, and a start after the end too", async () => {
    const fake = new FakeVenue()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })
    fake.mainnet.addToken({ name: "HYPE", index: 150 }).addPair({ base: "HYPE", quote: "USDC", index: 107 })
    const window = { startTime: Date.UTC(2026, 5, 15), endTime: Date.UTC(2026, 5, 15, 5) }

    expect((await funding(fake, { coin: "xyz:GOLD", ...window })).json).toHaveLength(5)
    for (const body of [
      { coin: "@107", ...window },
      { coin: "NOPE", ...window },
      { coin: "BTC", startTime: 2, endTime: 1 },
    ]) {
      const answer = await funding(fake, body)
      expect([answer.status, answer.json]).toEqual([500, null])
    }
  })

  test("422 without a coin or a start", async () => {
    const fake = new FakeVenue()

    expect((await post(fake, { type: "fundingHistory", startTime: 1 })).status).toBe(422)
    expect((await post(fake, { type: "fundingHistory", coin: "BTC" })).status).toBe(422)
    expect((await post(fake, { type: "fundingHistory", coin: "BTC", startTime: "1" })).status).toBe(422)
  })
})
