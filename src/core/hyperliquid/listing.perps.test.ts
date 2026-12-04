import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { readPerpDex } from "./listing.perps"
import { readRig } from "./read.fixtures"

const MARKETS = "Hyperliquid answered an unexpected list of perp markets."
const DEXS = "Hyperliquid answered an unexpected list of dexs."

describe("readPerpDex", () => {
  test("the own dex is one request, with no dex field", async () => {
    const { fake, venue } = readRig()
    const listing = await readPerpDex(venue(), null)

    expect(fake.requests.map((request) => [request.type, request.body])).toEqual([
      ["metaAndAssetCtxs", { type: "metaAndAssetCtxs" }],
    ])
    expect(listing.dex).toEqual({ index: 0, name: null, collateral_token: 0 })
    expect(listing.markets.map((market) => [market.coin, market.index, market.asset])).toEqual([
      ["BTC", 0, 0],
      ["ETH", 1, 1],
      ["SOL", 2, 2],
    ])
  })

  test("a builder dex is two requests in sequence: perpDexs finds it, then its meta is read with its name", async () => {
    const { fake, venue } = readRig()
    fake.mainnet
      .addDex({ name: "abc", markets: ["ONE"] })
      .addDex({ name: "xyz", collateralToken: 0, markets: ["GOLD", "OIL"] })
    const listing = await readPerpDex(venue(), "xyz")

    expect(fake.requests.map((request) => request.body)).toEqual([
      { type: "perpDexs" },
      { type: "metaAndAssetCtxs", dex: "xyz" },
    ])
    expect(listing.dex).toEqual({ index: 2, name: "xyz", collateral_token: 0 })
    expect(listing.markets.map((market) => market.coin)).toEqual(["xyz:GOLD", "xyz:OIL"])
  })

  test("the dex's collateral token is the one its meta names", async () => {
    const { fake, venue } = readRig()
    fake.mainnet.addToken({ name: "USDH", index: 360 }).addDex({ name: "xyz", collateralToken: 360, markets: ["GOLD"] })

    expect((await readPerpDex(venue(), "xyz")).dex.collateral_token).toBe(360)
  })

  test("an unknown dex is not_found from the listing and never asked of the venue, with the names that differ in case", async () => {
    const { fake, venue } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] }).addDex({ name: "abc" })
    const error = await toolError(readPerpDex(venue(), "XYZ"))

    expect(error.code).toBe("not_found")
    expect(error.message).toBe('No perp dex "XYZ" on Hyperliquid; method dexs lists them.')
    expect(error.details).toEqual({ candidates: ["xyz"], candidates_omitted: 0 })
    expect(fake.requests.map((request) => request.type)).toEqual(["perpDexs"])
  })

  test("a name that matches no dex at all has no candidates, and a long input is echoed cut", async () => {
    const { fake, venue } = readRig()
    const error = await toolError(readPerpDex(venue(), "q".repeat(100)))

    expect(error.details).toEqual({ candidates: [], candidates_omitted: 0 })
    expect(error.message).toBe(`No perp dex "${"q".repeat(40)}…" on Hyperliquid; method dexs lists them.`)
    expect(fake.requests).toHaveLength(1)
  })

  test("the own dex is never found as a builder dex, whatever it is called", async () => {
    const { venue } = readRig()

    expect((await toolError(readPerpDex(venue(), ""))).code).toBe("not_found")
  })

  test("asset ids follow the dex and the place in the universe; delisted markets keep their place", async () => {
    const { fake, venue } = readRig()
    fake.mainnet
      .setOwnMarkets(["A", { name: "B", delisted: true }, "C"])
      .addDex({ name: "xyz", markets: ["GOLD", { name: "OLD", delisted: true }, "OIL"] })
      .addDex({ name: "abc", markets: ["ONE"] })

    expect(
      (await readPerpDex(venue(), null)).markets.map((market) => [market.coin, market.asset, market.delisted]),
    ).toEqual([
      ["A", 0, false],
      ["B", 1, true],
      ["C", 2, false],
    ])
    expect((await readPerpDex(venue(), "xyz")).markets.map((market) => [market.index, market.asset])).toEqual([
      [0, 110_000],
      [1, 110_001],
      [2, 110_002],
    ])
    expect((await readPerpDex(venue(), "abc")).markets[0]?.asset).toBe(120_000)
  })

  test("each market is joined to its own figures by place, and keeps its size decimals and leverage", async () => {
    const { fake, venue } = readRig()
    fake.mainnet.setOwnMarkets([
      { name: "A", figures: { markPx: "1" }, szDecimals: 5, maxLeverage: 50 },
      { name: "B", figures: { markPx: "2" } },
    ])
    const { markets } = await readPerpDex(venue(), null)

    expect(markets.map((market) => market.figures.markPx)).toEqual(["1", "2"])
    expect(markets[0]).toMatchObject({ szDecimals: 5, maxLeverage: 50 })
  })

  test("the margin mode is normal, no_cross, strict_isolated, isolated_only, or the venue's own word cut", async () => {
    const { fake, venue } = readRig()
    const long = "x".repeat(300)
    fake.mainnet.setOwnMarkets([
      "PLAIN",
      { name: "NC", marginMode: "noCross" },
      { name: "SI", marginMode: "strictIsolated" },
      { name: "OLD", onlyIsolated: true },
      { name: "NEW", marginMode: "somethingNew" },
      { name: "LONG", marginMode: long },
      { name: "BOTH", marginMode: "noCross", onlyIsolated: true },
      { name: "PROTO", marginMode: "constructor" },
    ])
    const modes = (await readPerpDex(venue(), null)).markets.map((market) => market.marginMode)

    expect(modes).toEqual([
      "normal",
      "no_cross",
      "strict_isolated",
      "isolated_only",
      "somethingNew",
      "x".repeat(200),
      "no_cross",
      "constructor",
    ])
  })

  test("a figure list shorter or longer than the universe is upstream_error, never a guess", async () => {
    for (const change of [-1, 1]) {
      const { fake, venue } = readRig()
      fake.mainnet.addDex({ name: "xyz", markets: ["A", "B"] }).changeCtxLength("xyz", change)
      const error = await toolError(readPerpDex(venue(), "xyz"))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe(MARKETS)
    }
    const { fake, venue } = readRig()
    fake.mainnet.changeCtxLength(null, -3)
    expect((await toolError(readPerpDex(venue(), null))).message).toBe(MARKETS)
  })

  test("a market that does not fit its dex is upstream_error: no prefix, another dex's prefix, or a prefix on the own dex", async () => {
    for (const name of ["BTC", "abc:GOLD", "xyzGOLD"]) {
      const { fake, venue } = readRig()
      fake.mainnet.addDex({ name: "xyz", markets: ["GOLD", { name, verbatim: true }] })

      expect((await toolError(readPerpDex(venue(), "xyz"))).message).toBe(MARKETS)
    }
    const { fake, venue } = readRig()
    fake.mainnet.setOwnMarkets(["BTC", "xyz:GOLD"])
    expect((await toolError(readPerpDex(venue(), null))).message).toBe(MARKETS)
  })

  test("two dexs with one name cannot be told apart, which is upstream_error", async () => {
    const { fake, venue } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["A"] }).addDex({ name: "xyz", markets: ["B"] })

    expect((await toolError(readPerpDex(venue(), "xyz"))).message).toBe(DEXS)
  })
})
