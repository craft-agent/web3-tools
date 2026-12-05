import { describe, expect, test } from "bun:test"
import { HYPERLIQUID_NETWORKS } from "../chains/hyperliquid"
import { shown } from "../http/client.fixtures"
import { toolError } from "../rpc/client.fixtures"
import { HYPE_CONTRACT, populateSpot, readRig } from "./read.fixtures"

const MARKETS = "Hyperliquid answered an unexpected list of perp markets."
const PAIRS = "Hyperliquid answered an unexpected list of spot pairs."
const TOKENS = "Hyperliquid answered an unexpected list of spot tokens."
const TOKEN_ID = "0x" + "0".repeat(32)

const FIGURES = {
  funding: "0.0000125",
  openInterest: "1",
  oraclePx: "1",
  markPx: "1",
  midPx: "1",
  premium: "0",
  prevDayPx: "1",
  dayNtlVlm: "1",
  dayBaseVlm: "1",
  impactPxs: ["1", "1"],
}
const META = { universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }], collateralToken: 0 }

const SPOT_TOKEN = {
  name: "USDC",
  index: 0,
  szDecimals: 8,
  weiDecimals: 8,
  tokenId: TOKEN_ID,
  isCanonical: true,
  fullName: null,
  evmContract: null,
}
const SPOT_PAIR = { name: "@0", tokens: [0, 0], index: 0, isCanonical: false }
const SPOT_FIGURES = {
  coin: "@0",
  markPx: "1",
  midPx: null,
  prevDayPx: "1",
  dayNtlVlm: "1",
  dayBaseVlm: "1",
  circulatingSupply: "1",
  totalSupply: "1",
}
const SPOT = [{ tokens: [SPOT_TOKEN], universe: [SPOT_PAIR] }, [SPOT_FIGURES]]

describe("markets reads an answer of the wrong shape as an error, never as an empty list", () => {
  const wrong = [
    ["null", null],
    ["an object", {}],
    ["an empty list", []],
    ["a meta alone", [META]],
    ["three parts", [META, [FIGURES], 0]],
    ["figures that are no list", [META, {}]],
    ["a meta without its universe", [{ collateralToken: 0 }, []]],
    ["a market without a name", [{ universe: [{ szDecimals: 1, maxLeverage: 1 }], collateralToken: 0 }, [FIGURES]]],
    [
      "a market without size decimals",
      [{ universe: [{ name: "BTC", maxLeverage: 1 }], collateralToken: 0 }, [FIGURES]],
    ],
    ["a figure that is no number", [META, [{ ...FIGURES, markPx: "abc" }]]],
    ["a figure in an exponent", [META, [{ ...FIGURES, funding: "1e-5" }]]],
    ["a figure that is a number", [META, [{ ...FIGURES, markPx: 1 }]]],
    ["a missing figure", [META, [{ ...FIGURES, openInterest: undefined }]]],
    ["a null mark", [META, [{ ...FIGURES, markPx: null }]]],
    ["impact prices of one", [META, [{ ...FIGURES, impactPxs: ["1"] }]]],
  ] as const

  test.each(wrong)("%s", async (_label, json) => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "metaAndAssetCtxs", { json })
    const error = await toolError(call("markets"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(MARKETS)
  })

  test("keys the venue adds, in the meta, its markets and the figures, are ignored", async () => {
    const { fake, markets } = readRig()
    const [meta, figures] = fake.mainnet.metaAndAssetCtxs(null) as [{ universe: object[] }, object[]]
    fake.inject("mainnet", "metaAndAssetCtxs", {
      json: [
        { ...meta, added: 1, universe: meta.universe.map((market) => ({ ...market, added: [1] })) },
        figures.map((entry) => ({ ...entry, added: { deep: 1 } })),
      ],
    })

    expect((await markets()).markets).toHaveLength(3)
  })

  test("a builder dex's perpDexs that is of the wrong shape is an error too", async () => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "perpDexs", { json: [] })

    expect((await toolError(call("markets", { dex: "xyz" }))).message).toBe(
      "Hyperliquid answered an unexpected list of dexs.",
    )
  })

  test("a market name that does not fit the dex and lengths that differ are errors through the tool", async () => {
    const { fake, call } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD", { name: "BTC", verbatim: true }] })
    expect((await toolError(call("markets", { dex: "xyz" }))).message).toBe(MARKETS)

    const shorter = readRig()
    shorter.fake.mainnet.changeCtxLength(null, -1)
    expect((await toolError(shorter.call("markets"))).message).toBe(MARKETS)
  })

  test("a market the dex lists twice cannot be named: upstream_error", async () => {
    const { fake, call } = readRig()
    fake.mainnet.setOwnMarkets(["BTC", "BTC"])

    expect((await toolError(call("markets", { coin: "BTC" }))).message).toBe(MARKETS)
    expect((await call("markets")).markets?.markets).toHaveLength(2)
  })
})

describe("spots reads an answer of the wrong shape as an error, never as an empty list", () => {
  const wrong = [
    ["null", null],
    ["an object", {}],
    ["a meta alone", [SPOT[0]]],
    ["no tokens", [{ universe: [SPOT_PAIR] }, [SPOT_FIGURES]]],
    ["a token without its decimals", [{ tokens: [{ ...SPOT_TOKEN, szDecimals: undefined }], universe: [] }, []]],
    ["a token id of the wrong shape", [{ tokens: [{ ...SPOT_TOKEN, tokenId: "0x12" }], universe: [] }, []]],
    ["a token without its canonical flag", [{ tokens: [{ ...SPOT_TOKEN, isCanonical: undefined }], universe: [] }, []]],
    ["a token without a full name field", [{ tokens: [{ ...SPOT_TOKEN, fullName: undefined }], universe: [] }, []]],
    [
      "a contract that is no address",
      [{ tokens: [{ ...SPOT_TOKEN, evmContract: { address: "0x12" } }], universe: [] }, []],
    ],
    ["a pair with one token", [{ tokens: [SPOT_TOKEN], universe: [{ ...SPOT_PAIR, tokens: [0] }] }, []]],
    ["a pair without an index", [{ tokens: [SPOT_TOKEN], universe: [{ ...SPOT_PAIR, index: undefined }] }, []]],
    ["a figure that is no decimal", [SPOT[0], [{ ...SPOT_FIGURES, markPx: "x" }]]],
    ["a figure without its supply", [SPOT[0], [{ ...SPOT_FIGURES, totalSupply: undefined }]]],
    ["figures without a coin", [SPOT[0], [{ ...SPOT_FIGURES, coin: undefined }]]],
  ] as const

  test.each(wrong)("%s", async (_label, json) => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "spotMetaAndAssetCtxs", { json })
    const error = await toolError(call("spots"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(PAIRS)
  })

  test("a pair that names a token the list does not hold, or a token, a pair index or a pair name given twice, is upstream_error", async () => {
    const cases: [string, unknown][] = [
      [
        "a pair's token that is not listed",
        [{ tokens: [SPOT_TOKEN], universe: [{ ...SPOT_PAIR, tokens: [0, 9] }] }, []],
      ],
      ["a token index given twice", [{ tokens: [SPOT_TOKEN, SPOT_TOKEN], universe: [] }, []]],
      ["a pair index given twice", [{ tokens: [SPOT_TOKEN], universe: [SPOT_PAIR, { ...SPOT_PAIR, name: "@1" }] }, []]],
      ["a pair name given twice", [{ tokens: [SPOT_TOKEN], universe: [SPOT_PAIR, { ...SPOT_PAIR, index: 1 }] }, []]],
      ["figures for a listed pair given twice", [SPOT[0], [SPOT_FIGURES, SPOT_FIGURES]]],
    ]
    for (const [, json] of cases) {
      const { fake, call } = readRig()
      fake.inject("mainnet", "spotMetaAndAssetCtxs", { json })
      const error = await toolError(call("spots"))

      expect(error.code).toBe("upstream_error")
      expect([PAIRS, TOKENS]).toContain(error.message)
    }
  })

  test("a token given twice is reported as the token list, and figures given twice for a pair not listed are no error", async () => {
    const twice = readRig()
    twice.fake.inject("mainnet", "spotMetaAndAssetCtxs", {
      json: [{ tokens: [SPOT_TOKEN, SPOT_TOKEN], universe: [] }, []],
    })
    expect((await toolError(twice.call("spots"))).message).toBe(TOKENS)

    const stale = readRig()
    stale.fake.inject("mainnet", "spotMetaAndAssetCtxs", {
      json: [SPOT[0], [SPOT_FIGURES, { ...SPOT_FIGURES, coin: "@5" }, { ...SPOT_FIGURES, coin: "@5" }]],
    })
    expect((await stale.call("spots")).spots?.pairs).toHaveLength(1)
  })

  test("an empty listing is an answer, not an error", async () => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "spotMetaAndAssetCtxs", { json: [{ tokens: [], universe: [] }, []] })

    expect((await call("spots")).spots).toMatchObject({ pairs_total: 0, pairs: [], pairs_omitted: 0 })
  })

  test("keys the venue adds, in every part of the answer, are ignored", async () => {
    const { fake, call } = readRig()
    populateSpot(fake)
    const [meta, figures] = fake.mainnet.spotMetaAndAssetCtxs() as [{ tokens: object[]; universe: object[] }, object[]]
    fake.inject("mainnet", "spotMetaAndAssetCtxs", {
      json: [
        {
          ...meta,
          added: 1,
          tokens: meta.tokens.map((token) => ({ ...token, added: [1] })),
          universe: meta.universe.map((pair) => ({ ...pair, added: {} })),
        },
        figures.map((entry) => ({ ...entry, added: null })),
      ],
    })
    expect((await call("spots", { coin: "@107" })).spots?.pairs[0]?.base.evm_contract).toBe(HYPE_CONTRACT.shown)
  })
})

describe("markets and spots failures name the network and never the endpoint", () => {
  const reads = [
    ["markets", "metaAndAssetCtxs", {}],
    ["spots", "spotMetaAndAssetCtxs", {}],
    ["markets", "perpDexs", { dex: "xyz" }],
  ] as const

  test("a rate limit is rate_limited on either network, with the venue's wait", async () => {
    for (const network of HYPERLIQUID_NETWORKS) {
      for (const [method, type, args] of reads) {
        const { fake, call } = readRig()
        fake.testnet.addDex({ name: "xyz" })
        fake.mainnet.addDex({ name: "xyz" })
        fake.inject(network.key, type, { status: 429, headers: { "retry-after": "5" } })
        const error = await toolError(call(method, { network: network.key, ...args }))

        expect(error.code).toBe("rate_limited")
        expect(error.message).toBe(`${network.name} is rate limiting calls (retry after 5 s).`)
        for (const leaked of [new URL(network.api).host, "https://", "/info"])
          expect(shown(error)).not.toContain(leaked)
      }
    }
  })

  test("HTTP 500, 422 and 400 are upstream_error, whatever they carry", async () => {
    const answers = [
      { status: 500, body: null },
      { status: 422, body: "Failed to deserialize the JSON body into the target type" },
      { status: 400, body: "Failed to parse" },
    ]
    for (const answer of answers) {
      for (const [method, type] of reads.slice(0, 2)) {
        const { fake, call } = readRig()
        fake.inject("mainnet", type, answer)
        const error = await toolError(call(method))

        expect(error.code).toBe("upstream_error")
        expect(error.message).toBe(`Hyperliquid answered HTTP ${answer.status}.`)
      }
    }
  })

  test("a failed request is not retried, and a builder dex whose list failed asks nothing more", async () => {
    const { fake, call } = readRig()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })
    fake.inject("mainnet", "perpDexs", { status: 429 })
    await toolError(call("markets", { dex: "xyz" }))

    expect(fake.requests.map((request) => request.type)).toEqual(["perpDexs"])
  })

  test("a read of testnet asks nothing of mainnet, for each method and each form", async () => {
    const { fake, call } = readRig()
    populateSpot(fake)
    fake.testnet.addDex({ name: "tst", markets: ["ONE"] }).addPair({ base: 0, quote: 0 })
    await call("markets", { network: "testnet" })
    await call("markets", { network: "testnet", dex: "tst", coin: "ONE" })
    await call("spots", { network: "testnet" })
    await call("spots", { network: "testnet", coin: "@0" })

    expect(fake.requests.length).toBe(5)
    expect(fake.requests.every((request) => request.network === "testnet")).toBe(true)
  })
})
