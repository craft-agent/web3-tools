import { describe, expect, test } from "bun:test"
import { HYPERLIQUID_NETWORKS } from "../chains/hyperliquid"
import { shown } from "../http/client.fixtures"
import { toolError } from "../rpc/client.fixtures"
import { ADDRESSES, populate, rig } from "./read.dexs.fixtures"

const MARKETS = "Hyperliquid answered an unexpected list of perp markets."
const TOKENS = "Hyperliquid answered an unexpected list of spot tokens."
const DEXS = "Hyperliquid answered an unexpected list of dexs."

describe("dexs joins the venue's lists only when they fit", () => {
  test("a meta list as long as the dex list is required: one too short or too long is upstream_error", async () => {
    for (const metas of [(all: unknown[]) => all.slice(0, -1), (all: unknown[]) => [...all, all[0]]]) {
      const { fake, call } = rig()
      populate(fake)
      fake.inject("mainnet", "allPerpMetas", { json: metas(fake.mainnet.allPerpMetas()) })
      const error = await toolError(call({}))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe(MARKETS)
    }
  })

  test("a builder dex's market that does not start with its name is upstream_error", async () => {
    for (const market of ["BTC", "abc:GOLD", "xy:GOLD", "xyzGOLD"]) {
      const { fake, call } = rig()
      fake.mainnet.addDex({ name: "xyz", markets: ["GOLD", { name: market, verbatim: true }] })
      const error = await toolError(call({}))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe(MARKETS)
    }
  })

  test("a market of the own dex with a prefix is upstream_error", async () => {
    const { fake, call } = rig()
    fake.mainnet.setOwnMarkets(["BTC", "xyz:GOLD"])

    expect((await toolError(call({}))).message).toBe(MARKETS)
  })

  test("a collateral token the spot listing does not have, or lists twice, is upstream_error", async () => {
    const missing = rig()
    missing.fake.mainnet.addDex({ name: "abc", collateralToken: 999 })
    expect((await toolError(missing.call({}))).message).toBe(TOKENS)

    const twice = rig()
    twice.fake.mainnet.addToken({ name: "COPY", index: 0 })
    expect((await toolError(twice.call({}))).message).toBe(TOKENS)
  })

  test("the join is by place and not by name: two dexs in swapped metas fail the prefix check", async () => {
    const { fake, call } = rig()
    fake.mainnet.addDex({ name: "aaa", markets: ["ONE"] }).addDex({ name: "bbb", markets: ["TWO"] })
    const [own, first, second] = fake.mainnet.allPerpMetas()
    fake.inject("mainnet", "allPerpMetas", { json: [own, second, first] })

    expect((await toolError(call({}))).message).toBe(MARKETS)
  })
})

describe("dexs reads an answer of the wrong shape as an error, never as an empty list", () => {
  const wrong = [
    ["perpDexs", "an empty list", [], DEXS],
    ["perpDexs", "null", null, DEXS],
    ["perpDexs", "an object", {}, DEXS],
    ["perpDexs", "no own dex first", [{ name: "abc", fullName: "A", deployer: ADDRESSES.first.lower }], DEXS],
    ["perpDexs", "a dex without a deployer", [null, { name: "abc", fullName: "A" }], DEXS],
    [
      "perpDexs",
      "a deployer that is no address",
      [null, { name: "abc", fullName: "A", deployer: "0x12", oracleUpdater: null, feeRecipient: null }],
      DEXS,
    ],
    ["allPerpMetas", "an object", {}, MARKETS],
    ["allPerpMetas", "null", null, MARKETS],
    ["allPerpMetas", "a meta without its collateral", [{ universe: [] }], MARKETS],
    ["allPerpMetas", "a market without a name", [{ universe: [{}], collateralToken: 0 }], MARKETS],
    ["spotMeta", "a list", [], TOKENS],
    ["spotMeta", "tokens that are no list", { tokens: "none" }, TOKENS],
    ["spotMeta", "a token without an index", { tokens: [{ name: "USDC", tokenId: "0x" + "0".repeat(32) }] }, TOKENS],
    ["spotMeta", "a token id of the wrong shape", { tokens: [{ name: "USDC", index: 0, tokenId: "0x12" }] }, TOKENS],
  ] as const

  test.each(wrong)("%s answering %s", async (type, _label, json, message) => {
    const { fake, call } = rig()
    fake.inject("mainnet", type, { json })
    const error = await toolError(call({}))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(message)
  })
})

describe("dexs failures name the network and never the endpoint", () => {
  test("a rate limit on any of the three requests is rate_limited, on either network", async () => {
    for (const network of HYPERLIQUID_NETWORKS) {
      for (const type of ["perpDexs", "allPerpMetas", "spotMeta"]) {
        const { fake, call } = rig()
        fake.inject(network.key, type, { status: 429, headers: { "retry-after": "5" } })
        const error = await toolError(call({ network: network.key }))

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
    for (const network of HYPERLIQUID_NETWORKS) {
      for (const answer of answers) {
        const { fake, call } = rig()
        fake.inject(network.key, "allPerpMetas", answer)
        const error = await toolError(call({ network: network.key }))

        expect(error.code).toBe("upstream_error")
        expect(error.message).toBe(`${network.name} answered HTTP ${answer.status}.`)
        for (const leaked of [new URL(network.api).host, "https://", "/info"])
          expect(shown(error)).not.toContain(leaked)
      }
    }
  })

  test("a failed request is not retried: every request of the read is made at most once", async () => {
    const { fake, call } = rig()
    fake.inject("mainnet", "spotMeta", { status: 429 })
    await toolError(call({}))

    expect(fake.requests.length).toBeLessThanOrEqual(3)
    expect(fake.requests.filter((request) => request.type === "spotMeta")).toHaveLength(1)
  })
})
