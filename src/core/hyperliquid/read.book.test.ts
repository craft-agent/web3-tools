import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { TOKEN_IDS, populateSpot, readRig } from "./read.fixtures"
import { FAKE_NOW } from "./testing"

const BIDS = [
  { px: "100.1", sz: "2", n: 3 },
  { px: "100.0", sz: "1.5", n: 2 },
  { px: "99.95", sz: "4", n: 1 },
]
const ASKS = [
  { px: "100.25", sz: "1", n: 1 },
  { px: "100.3", sz: "0.5", n: 2 },
]
const UNEXPECTED = "Hyperliquid answered an unexpected order book."

function level(price: string, size = "1") {
  return { px: price, sz: size, n: 1 }
}

function bookRequests(fake: ReturnType<typeof readRig>["fake"]) {
  return fake.requests.filter((request) => request.type === "l2Book").map((request) => request.body)
}

describe("book", () => {
  test("shows the levels best first with the venue's figures, and the prices and totals computed exactly", async () => {
    const { fake, book } = readRig()
    fake.mainnet.market.setBook("BTC", { bids: BIDS, asks: ASKS })

    expect(await book({ coin: "BTC" })).toEqual({
      network: "mainnet",
      coin: "BTC",
      kind: "perp",
      asset: 0,
      sz_decimals: 4,
      price_decimals: 2,
      dex: { index: 0, name: null },
      delisted: false,
      time: "2026-06-15T12:34:56Z",
      bids: [
        { price: "100.1", size: "2", orders: 3 },
        { price: "100.0", size: "1.5", orders: 2 },
        { price: "99.95", size: "4", orders: 1 },
      ],
      asks: [
        { price: "100.25", size: "1", orders: 1 },
        { price: "100.3", size: "0.5", orders: 2 },
      ],
      levels_omitted: { bids: 0, asks: 0 },
      venue_cap_reached: { bids: false, asks: false },
      best_bid: "100.1",
      best_ask: "100.25",
      mid: "100.175",
      spread: "0.15",
      spread_bps: "14.97",
      crossed: false,
      depth: { bids: { size: "7.5", notional: "750" }, asks: { size: "1.5", notional: "150.4" } },
    })
    expect(bookRequests(fake)).toEqual([{ type: "l2Book", coin: "BTC" }])
  })

  test("the mid, the spread and the totals are exact where a float would not be", async () => {
    const { fake, book } = readRig()
    fake.mainnet.market.setBook("BTC", {
      bids: [level("0.1", "3"), level("0.07", "0.1")],
      asks: [level("0.2", "0.3")],
    })
    const result = await book({ coin: "BTC" })

    expect(result).toMatchObject({ mid: "0.15", spread: "0.1", spread_bps: "6666.67" })
    expect(result.depth).toEqual({ bids: { size: "3.1", notional: "0.31" }, asks: { size: "0.3", notional: "0.06" } })
  })

  test("shows the first `levels` of each side, counts the rest and says when the venue gave all it has", async () => {
    const { fake, book } = readRig()
    const full = await book({ coin: "BTC" })
    const all = await book({ coin: "BTC", levels: 20 })
    fake.mainnet.market.setBook("ETH", { bids: BIDS, asks: ASKS })
    const thin = await book({ coin: "ETH", levels: 2 })

    expect([full.bids.length, full.asks.length, full.levels_omitted]).toEqual([10, 10, { bids: 10, asks: 10 }])
    expect(full.venue_cap_reached).toEqual({ bids: true, asks: true })
    expect([all.bids.length, all.levels_omitted, all.venue_cap_reached]).toEqual([
      20,
      { bids: 0, asks: 0 },
      { bids: true, asks: true },
    ])
    expect([thin.bids.length, thin.asks.length, thin.levels_omitted, thin.venue_cap_reached]).toEqual([
      2,
      2,
      { bids: 1, asks: 0 },
      { bids: false, asks: false },
    ])
    expect(thin.depth.bids).toEqual({ size: "3.5", notional: "350.2" })
  })

  test("the depth covers the levels shown, and a side at the venue's cap is flagged for that side alone", async () => {
    const { fake, book } = readRig()
    fake.mainnet.market.setBook("BTC", {
      bids: Array.from({ length: 20 }, (_, i) => level(String(100 - i))),
      asks: [level("101")],
    })
    const result = await book({ coin: "BTC", levels: 5 })

    expect(result.venue_cap_reached).toEqual({ bids: true, asks: false })
    expect(result.depth.bids).toEqual({ size: "5", notional: "490" })
  })

  test("`sig_figs` is asked of the venue and named in the result, and left out when not given", async () => {
    const { fake, book } = readRig()
    const merged = await book({ coin: "BTC", sig_figs: 3 })
    const plain = await book({ coin: "BTC" })

    expect(bookRequests(fake)).toEqual([
      { type: "l2Book", coin: "BTC", nSigFigs: 3 },
      { type: "l2Book", coin: "BTC" },
    ])
    expect(merged.sig_figs).toBe(3)
    expect("sig_figs" in plain).toBe(false)
  })

  test("an empty side gives null for what needs both sides, never 0", async () => {
    const { fake, book } = readRig()
    fake.mainnet.market.setBook("BTC", { bids: BIDS })
    const result = await book({ coin: "BTC" })

    expect(result).toMatchObject({
      best_bid: "100.1",
      best_ask: null,
      mid: null,
      spread: null,
      spread_bps: null,
      crossed: false,
      asks: [],
      levels_omitted: { bids: 0, asks: 0 },
      depth: { bids: { size: "7.5", notional: "750" }, asks: null },
    })
  })

  test("a delisted market's empty book is returned as such, with delisted: true", async () => {
    const { fake, book } = readRig()
    fake.mainnet.setOwnMarkets(["BTC", { name: "OLD", delisted: true }])
    const result = await book({ coin: "OLD" })

    expect(result).toMatchObject({
      coin: "OLD",
      delisted: true,
      bids: [],
      asks: [],
      mid: null,
      depth: { bids: null, asks: null },
    })
    expect(result.venue_cap_reached).toEqual({ bids: false, asks: false })
  })

  test("a crossed book is returned as it is, flagged, with a spread that is 0 or negative", async () => {
    const { fake, book } = readRig()
    fake.mainnet.market.setBook("BTC", { bids: [level("101")], asks: [level("100")] })
    fake.mainnet.market.setBook("ETH", { bids: [level("100")], asks: [level("100")] })

    expect(await book({ coin: "BTC" })).toMatchObject({
      best_bid: "101",
      best_ask: "100",
      crossed: true,
      mid: "100.5",
      spread: "-1",
      spread_bps: "-99.5",
    })
    expect(await book({ coin: "ETH" })).toMatchObject({ crossed: true, spread: "0", spread_bps: "0" })
  })

  test("a spot pair by name, by its tickers and by @N is read under the venue's name for it, with its tokens", async () => {
    const { fake, book } = readRig()
    populateSpot(fake)
    const byIndex = await book({ coin: "@107" })
    const byTickers = await book({ coin: "HYPE/USDC" })
    const purr = await book({ coin: "@0" })

    expect(byIndex).toMatchObject({
      kind: "spot",
      coin: "@107",
      asset: 10107,
      pair: "HYPE/USDC",
      sz_decimals: 2,
      price_decimals: 6,
      base: { token: 150, token_id: TOKEN_IDS.hype },
      quote: { token: 0 },
    })
    expect(byIndex).not.toHaveProperty("dex")
    expect(byIndex).not.toHaveProperty("delisted")
    expect(byTickers.coin).toBe("@107")
    expect(purr).toMatchObject({ coin: "PURR/USDC", pair: "PURR/USDC" })
    expect(bookRequests(fake).map((body) => (body as { coin: string }).coin)).toEqual(["@107", "@107", "PURR/USDC"])
  })

  test("a builder perp is read by its dex's prefix or by `dex`, under the name the venue takes", async () => {
    const { fake, book } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })
    const prefixed = await book({ coin: "xyz:GOLD" })
    const withDex = await book({ coin: "GOLD", dex: "xyz" })

    expect(prefixed).toEqual(withDex)
    expect(prefixed).toMatchObject({ kind: "perp", coin: "xyz:GOLD", asset: 110_000, dex: { index: 1, name: "xyz" } })
    expect(bookRequests(fake)[0]).toEqual({ type: "l2Book", coin: "xyz:GOLD" })
  })

  test("a coin that is not listed is refused before l2Book is asked, naming what to list", async () => {
    const { fake, call } = readRig()
    populateSpot(fake)

    for (const coin of ["NOPE", "btc", "@999"]) {
      expect((await toolError(call("book", { coin }))).code).toBe("not_found")
    }
    expect(fake.requests.some((request) => request.type === "l2Book")).toBe(false)
  })

  test("a spot pair with a `dex` is refused before any request", async () => {
    const { fake, call } = readRig()

    expect((await toolError(call("book", { coin: "@107", dex: "xyz" }))).code).toBe("invalid_argument")
    expect(fake.requests).toEqual([])
  })

  test("the time is the venue's, whatever the clock", async () => {
    const { fake, book } = readRig()
    fake.now = FAKE_NOW + 60_000

    expect((await book({ coin: "BTC" })).time).toBe("2026-06-15T12:35:56Z")
  })
})

describe("book reads an answer that does not fit as an error", () => {
  const wrong = [
    ["another coin's book", { coin: "ETH", time: FAKE_NOW, levels: [[], []] }],
    ["a book without a coin", { time: FAKE_NOW, levels: [[], []] }],
    ["a book without a time", { coin: "BTC", levels: [[], []] }],
    ["a time no date can hold", { coin: "BTC", time: 9e15, levels: [[], []] }],
    ["a book of one side", { coin: "BTC", time: FAKE_NOW, levels: [[]] }],
    ["a book of three sides", { coin: "BTC", time: FAKE_NOW, levels: [[], [], []] }],
    ["levels that are no list", { coin: "BTC", time: FAKE_NOW, levels: {} }],
    ["null", null],
    ["a price that is no decimal", { coin: "BTC", time: FAKE_NOW, levels: [[{ px: "x", sz: "1", n: 1 }], []] }],
    ["a size in an exponent", { coin: "BTC", time: FAKE_NOW, levels: [[], [{ px: "1", sz: "1e3", n: 1 }]] }],
    ["a price of 0", { coin: "BTC", time: FAKE_NOW, levels: [[{ px: "0", sz: "1", n: 1 }], []] }],
    ["a negative price", { coin: "BTC", time: FAKE_NOW, levels: [[], [{ px: "-1", sz: "1", n: 1 }]] }],
    ["a size of 0", { coin: "BTC", time: FAKE_NOW, levels: [[{ px: "1", sz: "0.00", n: 1 }], []] }],
    ["a level without its orders", { coin: "BTC", time: FAKE_NOW, levels: [[{ px: "1", sz: "1" }], []] }],
    ["a deeper level that is bad", { coin: "BTC", time: FAKE_NOW, levels: [[level("2"), level("1", "0")], []] }],
  ] as const

  test.each(wrong)("%s", async (_label, json) => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "l2Book", { json })
    const error = await toolError(call("book", { coin: "BTC", levels: 1 }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(UNEXPECTED)
  })

  test("keys the venue adds are ignored", async () => {
    const { fake, book } = readRig()
    fake.inject("mainnet", "l2Book", {
      json: { coin: "BTC", time: FAKE_NOW, added: 1, levels: [[{ ...level("1"), added: [] }], [level("2")]] },
    })

    expect((await book({ coin: "BTC" })).mid).toBe("1.5")
  })
})
