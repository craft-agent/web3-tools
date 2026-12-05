import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { populateSpot, readRig } from "./read.fixtures"
import { resolveMarket } from "./resolve"

function setup() {
  const rig = readRig()
  populateSpot(rig.fake)
  rig.fake.mainnet.setOwnMarkets([
    { name: "BTC", szDecimals: 5 },
    { name: "OLD", delisted: true, szDecimals: 3 },
  ])
  rig.fake.mainnet
    .addDex({ name: "xyz", markets: [{ name: "GOLD", szDecimals: 2 }, "OIL"] })
    .addDex({ name: "abc", markets: ["ONE"] })
  const requestTypes = () => rig.fake.requests.map((request) => request.type)
  return { ...rig, requestTypes }
}

describe("resolveMarket perps", () => {
  test("a plain coin is a perp of the own dex, found by its exact name in one request", async () => {
    const { venue, requestTypes } = setup()

    expect(await resolveMarket(venue(), "BTC")).toEqual({
      kind: "perp",
      coin: "BTC",
      asset: 0,
      sz_decimals: 5,
      price_decimals: 1,
      delisted: false,
      dex: { index: 0, name: null },
    })
    expect(requestTypes()).toEqual(["metaAndAssetCtxs"])
  })

  test("a delisted perp resolves, flagged", async () => {
    const { venue } = setup()

    expect(await resolveMarket(venue(), "OLD")).toMatchObject({
      coin: "OLD",
      asset: 1,
      delisted: true,
      price_decimals: 3,
    })
  })

  test("<dex>:<COIN> is a perp of that builder dex, with its asset id from the dex's index and its place", async () => {
    const { venue, requestTypes } = setup()
    const market = await resolveMarket(venue(), "xyz:OIL")

    expect(market).toMatchObject({ kind: "perp", coin: "xyz:OIL", asset: 110_001, dex: { index: 1, name: "xyz" } })
    expect(requestTypes()).toEqual(["perpDexs", "metaAndAssetCtxs"])
    expect(await resolveMarket(venue(), "abc:ONE")).toMatchObject({ asset: 120_000, dex: { index: 2, name: "abc" } })
  })

  test("a bare coin with dex is that dex's market, and a prefix agreeing with dex is accepted", async () => {
    const { venue } = setup()

    expect(await resolveMarket(venue(), "GOLD", "xyz")).toMatchObject({
      kind: "perp",
      coin: "xyz:GOLD",
      asset: 110_000,
      price_decimals: 4,
    })
    expect(await resolveMarket(venue(), "xyz:GOLD", "xyz")).toMatchObject({ coin: "xyz:GOLD" })
  })

  test("a prefix naming another dex than dex, and an empty part around the separator, are invalid_argument before any request", async () => {
    const { venue, fake } = setup()

    expect((await toolError(resolveMarket(venue(), "abc:ONE", "xyz"))).code).toBe("invalid_argument")
    for (const coin of [":GOLD", "xyz:"])
      expect((await toolError(resolveMarket(venue(), coin))).code).toBe("invalid_argument")
    expect(fake.requests).toHaveLength(0)
  })

  test("a name the dex lacks is not_found, and one that differs only in case lists the market as a candidate", async () => {
    const { venue } = setup()
    const own = await toolError(resolveMarket(venue(), "btc"))
    const builder = await toolError(resolveMarket(venue(), "xyz:gold"))
    const bare = await toolError(resolveMarket(venue(), "gold", "xyz"))

    expect(own.code).toBe("not_found")
    expect(own.message).toBe('No perp market "btc" on Hyperliquid; method markets lists them.')
    expect(own.details).toEqual({ candidates: ["BTC"], candidates_omitted: 0 })
    expect(builder.details).toEqual({ candidates: ["xyz:GOLD"], candidates_omitted: 0 })
    expect(bare.details).toEqual({ candidates: ["xyz:GOLD"], candidates_omitted: 0 })
    expect((await toolError(resolveMarket(venue(), "GOLD"))).details).toEqual({ candidates: [], candidates_omitted: 0 })
  })

  test("an unknown dex is not_found from the dex list, and the venue's meta is never asked for it", async () => {
    const { venue, requestTypes } = setup()
    const error = await toolError(resolveMarket(venue(), "nope:GOLD"))

    expect(error.code).toBe("not_found")
    expect(error.message).toContain('No perp dex "nope"')
    expect(requestTypes()).toEqual(["perpDexs"])
    expect((await toolError(resolveMarket(venue(), "GOLD", "XYZ"))).code).toBe("not_found")
  })

  test("candidates are at most ten", async () => {
    const { venue, fake } = setup()
    const variants = Array.from({ length: 12 }, (_, index) =>
      Array.from("abcd", (letter, place) => ((index + 1) & (1 << place) ? letter.toUpperCase() : letter)).join(""),
    )
    fake.mainnet.setOwnMarkets(variants)
    const error = await toolError(resolveMarket(venue(), "abcd"))

    expect(error.details).toMatchObject({ candidates_omitted: 2 })
    expect((error.details as { candidates: string[] }).candidates).toEqual(variants.slice(0, 10))
  })
})

describe("resolveMarket spot", () => {
  test("@N and BASE/QUOTE are spot pairs, found by the spot listing in one request", async () => {
    const { venue, requestTypes } = setup()
    const pair = await resolveMarket(venue(), "@107")

    expect(pair).toMatchObject({
      kind: "spot",
      coin: "@107",
      asset: 10_107,
      sz_decimals: 2,
      price_decimals: 6,
      pair: { name: "@107", index: 107, base: { name: "HYPE", index: 150 }, quote: { name: "USDC", index: 0 } },
    })
    expect(requestTypes()).toEqual(["spotMetaAndAssetCtxs"])
    expect(await resolveMarket(venue(), "HYPE/USDH")).toMatchObject({ coin: "@230", asset: 10_230 })
  })

  test("the venue-named ticker keeps the venue's name as its coin, whether named by it or by @0", async () => {
    const { venue } = setup()

    for (const coin of ["PURR/USDC", "@0"]) {
      expect(await resolveMarket(venue(), coin)).toMatchObject({
        kind: "spot",
        coin: "PURR/USDC",
        asset: 10_000,
        sz_decimals: 4,
        price_decimals: 4,
      })
    }
  })

  test("a spot name with dex is invalid_argument before any request", async () => {
    const { venue, fake } = setup()

    for (const coin of ["@107", "HYPE/USDC"]) {
      expect((await toolError(resolveMarket(venue(), coin, "xyz"))).code).toBe("invalid_argument")
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("a refusal of the pair resolver passes through with its candidates, and a bare ticker is only ever a perp's name", async () => {
    const { venue } = setup()
    const caseOnly = await toolError(resolveMarket(venue(), "hype/usdc"))

    expect(caseOnly.code).toBe("not_found")
    expect((caseOnly.details as { candidates: unknown[] }).candidates).toHaveLength(1)
    expect((await toolError(resolveMarket(venue(), "HYPE"))).code).toBe("not_found")
  })
})
