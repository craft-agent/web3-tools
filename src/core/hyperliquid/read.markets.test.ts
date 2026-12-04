import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ownMarkets, readRig } from "./read.fixtures"

const BTC = {
  markPx: "50000",
  prevDayPx: "49000",
  oraclePx: "50001",
  midPx: "50000.5",
  premium: "0.0002",
  impactPxs: ["49990", "50010"] as [string, string],
  dayNtlVlm: "9000000.25",
  dayBaseVlm: "180.5",
  openInterest: "100.5",
  funding: "0.0000100",
}

describe("markets", () => {
  test("lists a market with its ids, its figures as the venue wrote them and the figures computed exactly", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.setOwnMarkets([{ name: "BTC", szDecimals: 5, maxLeverage: 40, figures: BTC }])
    const result = await markets()

    expect(result).toEqual({
      network: "mainnet",
      dex: { index: 0, name: null },
      collateral_token: 0,
      sort: "volume",
      listed: 1,
      delisted: 0,
      markets: [
        {
          coin: "BTC",
          asset: 0,
          sz_decimals: 5,
          price_decimals: 1,
          max_leverage: 40,
          margin_mode: "normal",
          delisted: false,
          mark: "50000",
          mid: "50000.5",
          oracle: "50001",
          prev_day: "49000",
          change_24h_pct: "2.04",
          volume_24h: "9000000.25",
          volume_24h_base: "180.5",
          open_interest: "100.5",
          open_interest_notional: "5025000",
          funding: "0.0000100",
          funding_apr_pct: "8.76",
          premium: "0.0002",
          impact_bid: "49990",
          impact_ask: "50010",
        },
      ],
      markets_omitted: 0,
    })
  })

  test("the own dex is read in one request and a builder dex in two, the first being perpDexs", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })
    await markets()
    expect(fake.requests.map((request) => request.type)).toEqual(["metaAndAssetCtxs"])

    fake.requests.length = 0
    const result = await markets({ dex: "xyz" })
    expect(fake.requests.map((request) => request.type)).toEqual(["perpDexs", "metaAndAssetCtxs"])
    expect(result).toMatchObject({ dex: { index: 1, name: "xyz" }, collateral_token: 0 })
    expect(result.markets.map((market) => [market.coin, market.asset])).toEqual([["xyz:GOLD", 110_000]])
  })

  test("price decimals are 6 less the size decimals, never below 0", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.setOwnMarkets([
      { name: "A", szDecimals: 0 },
      { name: "B", szDecimals: 5 },
      { name: "C", szDecimals: 6 },
      { name: "D", szDecimals: 8 },
    ])
    const result = await markets({ sort: "name" })

    expect(result.markets.map((market) => [market.sz_decimals, market.price_decimals])).toEqual([
      [0, 6],
      [5, 1],
      [6, 0],
      [8, 0],
    ])
  })

  test("a figure that is absent stays null: a market with no mid, premium or impact prices", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.setOwnMarkets([{ name: "A", figures: { midPx: null, premium: null, impactPxs: null } }])
    const [market] = (await markets()).markets

    expect(market).toMatchObject({ mid: null, premium: null, impact_bid: null, impact_ask: null })
  })

  test("a previous-day price of 0 gives no change, however the venue writes the zero", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.setOwnMarkets([{ name: "A", figures: { prevDayPx: "0.0" } }])

    expect((await markets()).markets[0]?.change_24h_pct).toBeNull()
  })

  test("the margin modes of the venue are worded as no_cross, strict_isolated, isolated_only and the like", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.setOwnMarkets([
      "A",
      { name: "B", marginMode: "noCross" },
      { name: "C", marginMode: "strictIsolated" },
      { name: "D", onlyIsolated: true },
      { name: "E", marginMode: "newMode" },
    ])
    const result = await markets({ sort: "name" })

    expect(result.markets.map((market) => market.margin_mode)).toEqual([
      "normal",
      "no_cross",
      "strict_isolated",
      "isolated_only",
      "newMode",
    ])
  })
})

describe("markets without a coin leaves delisted ones out and counts them", () => {
  test("they are counted, not listed, and a later market keeps its place in the asset ids", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.setOwnMarkets(["A", { name: "OLD", delisted: true }, "B"])
    const result = await markets({ sort: "name" })

    expect(result).toMatchObject({ listed: 2, delisted: 1, markets_omitted: 0 })
    expect(result.markets.map((market) => [market.coin, market.asset])).toEqual([
      ["A", 0],
      ["B", 2],
    ])
  })

  test("a delisted market named by coin is returned with delisted true and no mid price, and no sort", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.setOwnMarkets(["A", { name: "OLD", delisted: true }])
    const result = await markets({ coin: "OLD" })

    expect(result.sort).toBeUndefined()
    expect(result).toMatchObject({ listed: 1, delisted: 1, markets_omitted: 0 })
    expect(result.markets).toHaveLength(1)
    expect(result.markets[0]).toMatchObject({ coin: "OLD", asset: 1, delisted: true, mid: null, premium: null })
  })
})

describe("markets sorts", () => {
  const order = async (sort: string | undefined, figures: Record<string, Record<string, string>>) => {
    const { fake, markets } = readRig()
    ownMarkets(fake, figures)
    return (await markets(sort === undefined ? {} : { sort })).markets.map((market) => market.coin)
  }

  test("volume (the default) puts the largest notional volume first, compared exactly", async () => {
    const figures = {
      A: { dayNtlVlm: "100.000000000000000001" },
      B: { dayNtlVlm: "100.000000000000000002" },
      C: { dayNtlVlm: "99" },
    }

    expect(await order(undefined, figures)).toEqual(["B", "A", "C"])
    expect(await order("volume", figures)).toEqual(["B", "A", "C"])
  })

  test("open_interest compares the notional, open interest times mark, not the open interest in coins", async () => {
    const figures = {
      A: { openInterest: "1000", markPx: "1" },
      B: { openInterest: "10", markPx: "500" },
      C: { openInterest: "100", markPx: "20" },
    }

    expect(await order("open_interest", figures)).toEqual(["B", "C", "A"])
  })

  test("funding puts the largest absolute rate first, whatever its sign", async () => {
    const figures = {
      A: { funding: "0.00001" },
      B: { funding: "-0.00009" },
      C: { funding: "0.00004" },
      D: { funding: "-0.000001" },
    }

    expect(await order("funding", figures)).toEqual(["B", "C", "A", "D"])
  })

  test("change puts the largest absolute 24h change first, and a market with no change last", async () => {
    const figures = {
      A: { markPx: "101", prevDayPx: "100" },
      B: { markPx: "90", prevDayPx: "100" },
      C: { markPx: "5", prevDayPx: "0" },
      D: { markPx: "120", prevDayPx: "100" },
    }

    expect(await order("change", figures)).toEqual(["D", "B", "A", "C"])
  })

  test("name sorts A to Z, and equal values fall back to the name", async () => {
    expect(await order("name", { C: {}, A: {}, B: {} })).toEqual(["A", "B", "C"])
    expect(await order("volume", { C: {}, A: {}, B: {} })).toEqual(["A", "B", "C"])
  })
})

describe("markets cap", () => {
  const MANY = 25

  test("lists 20 by default and says how many it left out", async () => {
    const { fake, markets } = readRig()
    ownMarkets(
      fake,
      Object.fromEntries(Array.from({ length: MANY }, (_, index) => [`M${String(index).padStart(2, "0")}`, {}])),
    )
    const result = await markets()

    expect(result.markets).toHaveLength(20)
    expect(result.markets_omitted).toBe(5)
    expect(result.listed).toBe(MANY)
  })

  test("a limit lowers it and 100 is the most, the omitted count following the delisted ones being left out", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.setOwnMarkets(["A", "B", { name: "C", delisted: true }, "D"])

    expect(await markets({ limit: 2, sort: "name" })).toMatchObject({ markets_omitted: 1, listed: 3, delisted: 1 })
    expect((await markets({ limit: 3, sort: "name" })).markets_omitted).toBe(0)
    expect((await markets({ limit: 100 })).markets).toHaveLength(3)
  })
})

describe("markets coin forms", () => {
  test("a plain coin is of the own dex, and a prefixed one names its dex", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD", "OIL"] })

    expect((await markets({ coin: "BTC" })).markets[0]).toMatchObject({ coin: "BTC", asset: 0 })
    const result = await markets({ coin: "xyz:GOLD" })
    expect(result).toMatchObject({ dex: { index: 1, name: "xyz" }, listed: 2 })
    expect(result.markets.map((market) => market.coin)).toEqual(["xyz:GOLD"])
  })

  test("a bare coin with dex is the dex's market, and the same prefixed coin with the same dex agrees", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD", "OIL"] })

    expect((await markets({ coin: "OIL", dex: "xyz" })).markets[0]).toMatchObject({ coin: "xyz:OIL", asset: 110_001 })
    expect((await markets({ coin: "xyz:OIL", dex: "xyz" })).markets[0]?.coin).toBe("xyz:OIL")
  })

  test("a prefix that names another dex than dex is invalid_argument before any request", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] }).addDex({ name: "abc", markets: ["ONE"] })
    const error = await toolError(markets({ coin: "abc:ONE", dex: "xyz" }))

    expect(error.code).toBe("invalid_argument")
    expect(fake.requests).toHaveLength(0)
  })

  test("an empty dex or coin around the separator is invalid_argument", async () => {
    const { fake, markets } = readRig()
    for (const coin of [":GOLD", "xyz:"]) {
      expect((await toolError(markets({ coin }))).code).toBe("invalid_argument")
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("a name that differs only in case is not_found with the market as the candidate, and one the dex lacks has none", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })

    const lower = await toolError(markets({ coin: "btc" }))
    expect(lower.code).toBe("not_found")
    expect(lower.message).toBe('No perp market "btc" on Hyperliquid; method markets lists them.')
    expect(lower.details).toEqual({ candidates: ["BTC"], candidates_omitted: 0 })
    expect((await toolError(markets({ coin: "xyz:gold" }))).details).toEqual({
      candidates: ["xyz:GOLD"],
      candidates_omitted: 0,
    })
    expect((await toolError(markets({ coin: "NOPE" }))).details).toEqual({ candidates: [], candidates_omitted: 0 })
  })

  test("an unknown dex is not_found and a market of another dex is not found in this one", async () => {
    const { fake, markets } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })

    expect((await toolError(markets({ dex: "nope" }))).code).toBe("not_found")
    expect((await toolError(markets({ coin: "GOLD" }))).code).toBe("not_found")
  })

  test("a coin with sort or limit, and a spot name, are invalid_argument before any request; the spot one points to spots", async () => {
    const { fake, markets } = readRig()

    expect((await toolError(markets({ coin: "BTC", sort: "name" }))).code).toBe("invalid_argument")
    expect((await toolError(markets({ coin: "BTC", limit: 3 }))).code).toBe("invalid_argument")
    for (const coin of ["@107", "PURR/USDC"]) {
      const error = await toolError(markets({ coin }))
      expect(error.code).toBe("invalid_argument")
      expect(error.message).toContain("method spots")
    }
    expect(fake.requests).toHaveLength(0)
  })
})
