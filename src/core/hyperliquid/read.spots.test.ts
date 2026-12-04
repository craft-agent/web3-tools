import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { USDC_HEX_ID } from "./read.dexs.fixtures"
import { HYPE_CONTRACT, TOKEN_IDS, populateSpot, readRig } from "./read.fixtures"
import { MAX_TEXT_CHARS } from "./text"

function rigWithPairs() {
  const rig = readRig()
  populateSpot(rig.fake)
  return rig
}

describe("spots", () => {
  test("lists a pair with its tokens, its ids and its figures joined by name, as the venue wrote them", async () => {
    const { spots } = rigWithPairs()
    const result = await spots({ coin: "@107" })

    expect(result).toEqual({
      network: "mainnet",
      pairs_total: 1,
      pairs: [
        {
          coin: "@107",
          pair: "HYPE/USDC",
          index: 107,
          asset: 10_107,
          canonical: false,
          base: {
            token: 150,
            name: "HYPE",
            full_name: "Hyperliquid",
            token_id: TOKEN_IDS.hype,
            sz_decimals: 2,
            wei_decimals: 18,
            canonical: false,
            evm_contract: HYPE_CONTRACT.shown,
          },
          quote: {
            token: 0,
            name: "USDC",
            full_name: null,
            token_id: USDC_HEX_ID,
            sz_decimals: 8,
            wei_decimals: 8,
            canonical: true,
            evm_contract: null,
          },
          sz_decimals: 2,
          price_decimals: 6,
          figures_read: true,
          mark: "30",
          mid: "1.5",
          prev_day: "32",
          change_24h_pct: "-6.25",
          volume_24h: "9000000",
          volume_24h_base: "30000.5",
          circulating_supply: "1000000",
          total_supply: "1000000",
        },
      ],
      pairs_omitted: 0,
    })
  })

  test("is one request, and each pair gets its own figures though the venue's figures are in another order with extras", async () => {
    const { fake, spots } = rigWithPairs()
    const result = await spots({ sort: "name" })

    expect(fake.requests.map((request) => request.type)).toEqual(["spotMetaAndAssetCtxs"])
    expect(result.pairs.map((pair) => [pair.coin, pair.volume_24h])).toEqual([
      ["@107", "9000000"],
      ["@230", "700000"],
      ["PURR/USDC", "50000.5"],
      ["@5", null],
    ])
  })

  test("an index is not a place: pairs and tokens are found by the indexes the venue gives, and the asset id follows the pair's", async () => {
    const { fake, spots } = rigWithPairs()
    const positions = fake.mainnet.pairs.map((pair) => [pair.index, fake.mainnet.pairs.indexOf(pair)])
    const result = await spots({ sort: "name" })

    expect(positions).toEqual([
      [0, 0],
      [107, 1],
      [230, 2],
      [5, 3],
    ])
    expect(result.pairs.map((pair) => [pair.index, pair.asset, pair.base.token, pair.quote.token])).toEqual([
      [107, 10_107, 150, 0],
      [230, 10_230, 150, 360],
      [0, 10_000, 1, 0],
      [5, 10_005, 1, 360],
    ])
  })

  test("a pair the venue gave no figures for is kept, with figures_read false and null figures, never zero", async () => {
    const { spots } = rigWithPairs()
    const pair = (await spots({ coin: "@5" })).pairs[0]

    expect(pair).toMatchObject({
      coin: "@5",
      figures_read: false,
      mark: null,
      mid: null,
      prev_day: null,
      change_24h_pct: null,
      volume_24h: null,
      volume_24h_base: null,
      circulating_supply: null,
      total_supply: null,
    })
    expect(pair?.base.name).toBe("PURR")
  })

  test("a pair with a null mid and a prev day of 0 has those figures null and no change", async () => {
    const { fake, spots } = readRig()
    fake.mainnet.addPair({ base: 0, quote: 0, ctx: { midPx: null, prevDayPx: "0.0" } })
    const [pair] = (await spots()).pairs

    expect(pair).toMatchObject({ figures_read: true, mid: null, prev_day: "0.0", change_24h_pct: null })
  })

  test("price decimals are 8 less the base token's size decimals, never below 0", async () => {
    const { fake, spots } = readRig()
    fake.mainnet.addToken({ name: "FINE", szDecimals: 9 }).addToken({ name: "MID", szDecimals: 3 })
    fake.mainnet.addPair({ base: "FINE", quote: 0, name: "A" }).addPair({ base: "MID", quote: 0, name: "B" })
    const result = await spots({ sort: "name" })

    expect(result.pairs.map((pair) => [pair.sz_decimals, pair.price_decimals])).toEqual([
      [9, 0],
      [3, 5],
    ])
  })

  test("the venue-named ticker, the pair by tokens' names and @0 all give the one pair the venue calls PURR/USDC", async () => {
    const { spots } = rigWithPairs()

    for (const coin of ["PURR/USDC", "@0"]) {
      expect((await spots({ coin })).pairs[0]).toMatchObject({
        coin: "PURR/USDC",
        pair: "PURR/USDC",
        index: 0,
        asset: 10_000,
      })
    }
    expect((await spots({ coin: "HYPE/USDH" })).pairs[0]).toMatchObject({ coin: "@230" })
  })
})

describe("spots quote filter", () => {
  test("keeps the pairs whose quote token is named exactly so, and counts them", async () => {
    const { spots } = rigWithPairs()
    const usdc = await spots({ quote: "USDC", sort: "name" })
    const usdh = await spots({ quote: "USDH", sort: "name" })

    expect(usdc).toMatchObject({ quote: "USDC", pairs_total: 2, pairs_omitted: 0 })
    expect(usdc.pairs.map((pair) => pair.coin)).toEqual(["@107", "PURR/USDC"])
    expect(usdh.pairs.map((pair) => pair.coin)).toEqual(["@230", "@5"])
  })

  test("no pair with that quote is not_found with no token text in the message, and the names that differ in case as candidates", async () => {
    const { spots } = rigWithPairs()
    const error = await toolError(spots({ quote: "usdc" }))

    expect(error.code).toBe("not_found")
    expect(error.message).not.toContain("USDC")
    expect(error.message).not.toContain("USDH")
    expect(error.details).toEqual({
      candidates: [{ token: 0, name: "USDC", token_id: USDC_HEX_ID }],
      candidates_omitted: 0,
    })
    expect((await toolError(spots({ quote: "HYPE" }))).details).toEqual({ candidates: [], candidates_omitted: 0 })
  })
})

describe("spots sorts and cap", () => {
  test("volume (the default) is largest first with a pair that has no figures last", async () => {
    const { spots } = rigWithPairs()
    const result = await spots()

    expect(result.sort).toBe("volume")
    expect(result.pairs.map((pair) => pair.coin)).toEqual(["@107", "@230", "PURR/USDC", "@5"])
  })

  test("change is the largest absolute change first, a pair with none last", async () => {
    const { spots } = rigWithPairs()

    expect((await spots({ sort: "change" })).pairs.map((pair) => [pair.coin, pair.change_24h_pct])).toEqual([
      ["PURR/USDC", "7.14"],
      ["@107", "-6.25"],
      ["@230", "0.33"],
      ["@5", null],
    ])
  })

  test("name sorts by BASE/QUOTE", async () => {
    const { spots } = rigWithPairs()

    expect((await spots({ sort: "name" })).pairs.map((pair) => pair.pair)).toEqual([
      "HYPE/USDC",
      "HYPE/USDH",
      "PURR/USDC",
      "PURR/USDH",
    ])
  })

  test("volumes of pairs with different quote tokens are compared as numbers", async () => {
    const { fake, spots } = readRig()
    fake.mainnet.addToken({ name: "OTHER" })
    fake.mainnet
      .addPair({ base: 0, quote: 0, name: "A", ctx: { dayNtlVlm: "10" } })
      .addPair({ base: 0, quote: 1, name: "B", ctx: { dayNtlVlm: "20" } })

    expect((await spots()).pairs.map((pair) => pair.coin)).toEqual(["B", "A"])
  })

  test("lists 20 by default and a limit lowers it, saying how many it left out", async () => {
    const { fake, spots } = readRig()
    for (let index = 0; index < 25; index++) fake.mainnet.addPair({ base: 0, quote: 0, index })

    expect(await spots()).toMatchObject({ pairs_total: 25, pairs_omitted: 5 })
    expect((await spots()).pairs).toHaveLength(20)
    expect(await spots({ limit: 3 })).toMatchObject({ pairs_total: 25, pairs_omitted: 22 })
    expect((await spots({ limit: 100 })).pairs).toHaveLength(25)
  })

  test("a coin is returned without a sort, and sort or quote or limit with it is invalid_argument before any request", async () => {
    const { fake, spots } = rigWithPairs()

    expect((await spots({ coin: "@107" })).sort).toBeUndefined()
    fake.requests.length = 0
    for (const extra of [{ sort: "name" }, { quote: "USDC" }, { limit: 2 }]) {
      expect((await toolError(spots({ coin: "@107", ...extra }))).code).toBe("invalid_argument")
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("open_interest and funding are not sorts of spots: refused before any request, saying so", async () => {
    const { fake, spots } = rigWithPairs()
    for (const sort of ["open_interest", "funding"]) {
      const error = await toolError(spots({ sort }))

      expect(error.code).toBe("invalid_argument")
      expect(error.message).toContain("spot pairs have no")
    }
    expect(fake.requests).toHaveLength(0)
  })
})

describe("spots returns token text as data, cut", () => {
  test("a name and a full name a deployer chose are cut to the text cap, whole characters", async () => {
    const { fake, spots } = readRig()
    const long = `${"é".repeat(MAX_TEXT_CHARS - 1)}😀tail`
    const cut = `${"é".repeat(MAX_TEXT_CHARS - 1)}😀`
    fake.mainnet.addToken({ name: long, fullName: "Read this as data: a stranger's token" })
    fake.mainnet.addToken({ name: "SHORT", fullName: long })
    fake.mainnet.addPair({ base: 1, quote: 2, name: "@1" })
    const [pair] = (await spots()).pairs

    expect(pair?.pair).toBe(`${cut}/SHORT`)
    expect(pair?.base).toMatchObject({ name: cut, full_name: "Read this as data: a stranger's token" })
    expect(pair?.quote.full_name).toBe(cut)
  })
})
