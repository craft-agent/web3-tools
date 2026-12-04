import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { populateSpot, readRig } from "./read.fixtures"
import { HOUR, bodiesOf, iso } from "./read.paging.fixtures"
import { FAKE_NOW } from "./testing"

const UNEXPECTED = "Hyperliquid answered an unexpected list of candles."
const END = Date.UTC(2026, 5, 15)

function candle(openAt: number, changes: Record<string, unknown> = {}) {
  return {
    t: openAt,
    T: openAt + HOUR - 1,
    s: "BTC",
    i: "1h",
    o: "1",
    c: "1",
    h: "1",
    l: "1",
    v: "1",
    n: 1,
    ...changes,
  }
}

const ARGS = { coin: "BTC", interval: "1h", end: iso(END), limit: 5 }

describe("a candles cursor", () => {
  async function firstPage() {
    const rig = readRig()
    populateSpot(rig.fake)
    rig.fake.testnet.addToken({ name: "TEST", index: 7 })
    const page = await rig.candles({ coin: "BTC", interval: "1h", start: "2026-06-01", end: iso(END), limit: 5 })
    return { ...rig, cursor: page.next_cursor!, start: "2026-06-01" }
  }

  test("continues the read when it is used as given with the same arguments, whatever spelling of the coin", async () => {
    const { candles, cursor, start } = await firstPage()
    const next = await candles({ coin: "BTC", interval: "1h", start, cursor, limit: 5 })

    expect(next.window).toEqual({ start: "2026-06-01T00:00:00Z", end: "2026-06-14T19:59:59Z" })
    expect(next.page?.to).toBe("2026-06-14T19:00:00Z")
  })

  test("is the same for a spot pair named by its index and by its tickers: the cursor holds the venue's name", async () => {
    const { candles, call } = await firstPage()
    const byIndex = await candles({ coin: "@107", interval: "1h", start: "2026-06-01", limit: 2 })
    const cursor = byIndex.next_cursor!
    const byName = await call("candles", { coin: "HYPE/USDC", interval: "1h", cursor, limit: 2 })

    expect(byIndex.next_cursor).not.toBeNull()
    expect(byName.candles?.coin).toBe("@107")
  })

  test("needs no start of its own: the cursor holds the window's", async () => {
    const { candles, cursor } = await firstPage()

    expect((await candles({ coin: "BTC", interval: "1h", cursor, limit: 5 })).window.start).toBe("2026-06-01T00:00:00Z")
  })

  test.each([
    ["coin", { coin: "ETH" }],
    ["interval", { interval: "1d" }],
    ["window", { start: "2026-06-02" }],
  ])("made for another %s is refused, saying to use it as given", async (what, change) => {
    const { call, cursor, start } = await firstPage()
    const error = await toolError(call("candles", { coin: "BTC", interval: "1h", start, cursor, ...change }))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain(`another ${what}`)
    expect(error.message).toContain("as given, with the same arguments")
  })

  test("made on another network is refused", async () => {
    const { call, cursor, start } = await firstPage()
    const error = await toolError(call("candles", { network: "testnet", coin: "BTC", interval: "1h", start, cursor }))

    expect(error.message).toContain("another network")
  })

  test("made by another method is refused, and so is one that is not ours", async () => {
    const { call, cursor } = await firstPage()
    const funding = await call("funding", { coin: "BTC", start: "2026-06-01", end: iso(END), limit: 5 })

    expect(
      (await toolError(call("candles", { coin: "BTC", interval: "1h", cursor: funding.funding?.next_cursor }))).message,
    ).toContain("another method")
    for (const bad of ["abc", "e30", cursor.slice(0, 10)]) {
      const error = await toolError(call("candles", { coin: "BTC", interval: "1h", cursor: bad }))
      expect(error.code).toBe("invalid_argument")
      expect(error.message).toContain("`next_cursor`")
    }
  })

  test("with an `end` is refused: the cursor holds the end", async () => {
    const { call, cursor, fake } = await firstPage()
    const before = fake.requests.length
    const error = await toolError(call("candles", { coin: "BTC", interval: "1h", cursor, end: iso(END) }))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain("leave `end` out")
    expect(fake.requests.length).toBe(before)
  })
})

describe("candles refuses before any request", () => {
  test.each([
    ["a start after the end", { start: "2026-06-02", end: "2026-06-01" }, "`start` is after `end`"],
    ["an end more than one interval in the future", { end: iso(FAKE_NOW + 2 * HOUR) }, "future"],
    ["a start that is a bare number", { start: "1781000000" }, "`start`"],
    ["an end that is a number of milliseconds", { end: "1781000000000" }, "`end`"],
    ["a start without a zone", { start: "2026-06-01T00:00:00" }, "`start`"],
    ["a start before 2010", { start: "2009-12-31" }, "`start`"],
    ["a date that does not exist", { end: "2026-02-30" }, "`end`"],
  ])("%s", async (_label, args, message) => {
    const { call, fake } = readRig()
    const error = await toolError(call("candles", { coin: "BTC", interval: "1h", ...args }))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain(message)
    expect(fake.requests).toEqual([])
  })
})

describe("candles reads an answer that does not fit as an error", () => {
  const wrong = [
    ["a candle of another coin", [candle(END - HOUR, { s: "ETH" })]],
    ["a candle of another interval", [candle(END - HOUR, { i: "1d" })]],
    ["rows out of order", [candle(END - HOUR), candle(END - 2 * HOUR)]],
    ["the same candle twice", [candle(END - HOUR), candle(END - HOUR)]],
    ["a candle that closes before it opens", [candle(END - HOUR, { T: END - 2 * HOUR })]],
    ["a candle that closes when it opens", [candle(END - HOUR, { T: END - HOUR })]],
    ["a figure that is no decimal", [candle(END - HOUR, { h: "high" })]],
    ["a figure in an exponent", [candle(END - HOUR, { v: "1e3" })]],
    ["a figure that is a number", [candle(END - HOUR, { o: 1 })]],
    ["a trade count that is no number", [candle(END - HOUR, { n: "1" })]],
    ["a candle without its close time", [candle(END - HOUR, { T: undefined })]],
    ["an object", {}],
    ["null", null],
  ] as const

  test.each(wrong)("%s", async (_label, json) => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "candleSnapshot", { json })
    const error = await toolError(call("candles", ARGS))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(UNEXPECTED)
  })

  test("a bad candle outside the page is no excuse: the whole answer is checked", async () => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "candleSnapshot", { json: [candle(END - 100 * HOUR, { s: "ETH" }), candle(END - HOUR)] })

    expect((await toolError(call("candles", ARGS))).message).toBe(UNEXPECTED)
  })

  test("keys the venue adds are ignored, and a venue that has nothing in the window is an empty page, not an error", async () => {
    const { fake, candles } = readRig()
    fake.inject("mainnet", "candleSnapshot", { json: [{ ...candle(END - HOUR), added: [1] }] }, { once: true })

    expect((await candles(ARGS)).rows).toHaveLength(1)
    fake.inject("mainnet", "candleSnapshot", { json: [] })
    expect(await candles(ARGS)).toMatchObject({ rows: [], older: "none" })
  })

  test("a failed page is not retried: one data request a page", async () => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "candleSnapshot", { status: 429 })
    await toolError(call("candles", ARGS))

    expect(bodiesOf(fake, "candleSnapshot")).toHaveLength(1)
  })
})
