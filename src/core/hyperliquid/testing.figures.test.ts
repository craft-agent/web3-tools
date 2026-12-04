import { describe, expect, test } from "bun:test"
import { FAKE_STALE_COIN, FakeVenue } from "./testing"

const MAINNET_HOST = "api.hyperliquid.xyz"
const TESTNET_HOST = "api.hyperliquid-testnet.xyz"

type Meta = { universe: { name: string; isDelisted?: boolean; marginMode?: string; onlyIsolated?: boolean }[] }
type Figures = Record<string, unknown>

async function post(fake: FakeVenue, body: unknown, host = MAINNET_HOST): Promise<Response> {
  return fake.fetch(`https://${host}/info`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function metaAndCtxs(fake: FakeVenue, dex?: string): Promise<[Meta, Figures[]]> {
  const body = dex === undefined ? { type: "metaAndAssetCtxs" } : { type: "metaAndAssetCtxs", dex }
  return (await (await post(fake, body)).json()) as [Meta, Figures[]]
}

type SpotAnswer = [
  {
    tokens: { name: string; index: number }[]
    universe: { name: string; index: number; tokens: number[]; isCanonical: boolean }[]
  },
  Figures[],
]

async function spotAnswer(fake: FakeVenue, host = MAINNET_HOST): Promise<SpotAnswer> {
  return (await (await post(fake, { type: "spotMetaAndAssetCtxs" }, host)).json()) as SpotAnswer
}

describe("FakeVenue metaAndAssetCtxs", () => {
  test("answers the own dex without a dex and a builder dex with one, each with one set of figures per market", async () => {
    const fake = new FakeVenue()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD", "OIL"] })

    const [ownMeta, ownCtxs] = await metaAndCtxs(fake)
    const [xyzMeta, xyzCtxs] = await metaAndCtxs(fake, "xyz")

    expect(ownMeta.universe.map((market) => market.name)).toEqual(["BTC", "ETH", "SOL"])
    expect(ownCtxs).toHaveLength(3)
    expect(xyzMeta.universe.map((market) => market.name)).toEqual(["xyz:GOLD", "xyz:OIL"])
    expect(xyzCtxs).toHaveLength(2)
    expect(ownCtxs[0]).toMatchObject({
      markPx: expect.any(String),
      midPx: expect.any(String),
      impactPxs: expect.any(Array),
    })
  })

  test("an unknown dex is the venue's 500 with null, and the figures carry no name", async () => {
    const fake = new FakeVenue()
    const unknown = await post(fake, { type: "metaAndAssetCtxs", dex: "nope" })
    const [, figures] = await metaAndCtxs(fake)

    expect(unknown.status).toBe(500)
    expect(await unknown.json()).toBeNull()
    expect(figures.every((entry) => !("name" in entry) && !("coin" in entry))).toBe(true)
  })

  test("a delisted market has null mid, premium and impact prices, and figures and margin modes can be set", async () => {
    const fake = new FakeVenue()
    fake.mainnet.setOwnMarkets([
      { name: "OLD", delisted: true },
      { name: "NEW", figures: { markPx: "7", midPx: null }, marginMode: "noCross" },
      { name: "ISO", onlyIsolated: true },
    ])
    const [meta, figures] = await metaAndCtxs(fake)

    expect(figures[0]).toMatchObject({ midPx: null, premium: null, impactPxs: null })
    expect(figures[1]).toMatchObject({ markPx: "7", midPx: null, premium: "0.0001" })
    expect(meta.universe[0]?.isDelisted).toBe(true)
    expect(meta.universe[1]?.marginMode).toBe("noCross")
    expect(meta.universe[2]?.onlyIsolated).toBe(true)
  })

  test("the lengths can be broken, shorter or longer, per dex", async () => {
    const fake = new FakeVenue()
    fake.mainnet
      .addDex({ name: "xyz", markets: ["A", "B"] })
      .changeCtxLength(null, -1)
      .changeCtxLength("xyz", 2)

    expect((await metaAndCtxs(fake))[1]).toHaveLength(2)
    expect((await metaAndCtxs(fake, "xyz"))[1]).toHaveLength(4)
  })

  test("each network answers from its own state", async () => {
    const fake = new FakeVenue()
    fake.testnet.addDex({ name: "tst", markets: ["ONE"] })

    expect((await post(fake, { type: "metaAndAssetCtxs", dex: "tst" })).status).toBe(500)
    expect((await post(fake, { type: "metaAndAssetCtxs", dex: "tst" }, TESTNET_HOST)).status).toBe(200)
  })
})

describe("FakeVenue spotMetaAndAssetCtxs", () => {
  test("lists the pairs with indexes that are not their places, and tokens likewise", async () => {
    const fake = new FakeVenue()
    fake.mainnet.addToken({ name: "AAA", index: 40 }).addToken({ name: "BBB" })
    fake.mainnet.addPair({ base: "AAA", quote: 0, index: 9 }).addPair({ base: 41, quote: "AAA", name: "BBB/AAA" })
    const [meta] = await spotAnswer(fake)

    expect(meta.tokens.map((token) => token.index)).toEqual([0, 40, 41])
    expect(meta.universe).toEqual([
      { name: "@9", tokens: [40, 0], index: 9, isCanonical: false },
      { name: "BBB/AAA", tokens: [41, 40], index: 10, isCanonical: false },
    ])
  })

  test("the figures come in another order than the pairs, with an entry for a pair that is not listed", async () => {
    const fake = new FakeVenue()
    fake.mainnet
      .addPair({ base: 0, quote: 0, index: 1, name: "@1" })
      .addPair({ base: 0, quote: 0, index: 2, name: "@2" })
    fake.mainnet.addUnlistedCtx("@77", { markPx: "9" })
    const [meta, figures] = await spotAnswer(fake)

    expect(meta.universe.map((pair) => pair.name)).toEqual(["@1", "@2"])
    expect(figures.map((entry) => entry.coin)).toEqual([FAKE_STALE_COIN, "@77", "@2", "@1"])
    expect(figures[1]).toMatchObject({ markPx: "9" })
  })

  test("a pair can be added without figures, and its figures can be set", async () => {
    const fake = new FakeVenue()
    fake.mainnet
      .addPair({ base: 0, quote: 0, name: "ONE", noCtx: true })
      .addPair({ base: 0, quote: 0, name: "TWO", isCanonical: true, ctx: { dayNtlVlm: "5", midPx: null } })
    const [meta, figures] = await spotAnswer(fake)

    expect(figures.some((entry) => entry.coin === "ONE")).toBe(false)
    expect(figures.find((entry) => entry.coin === "TWO")).toMatchObject({ dayNtlVlm: "5", midPx: null })
    expect(meta.universe[1]).toMatchObject({ name: "TWO", isCanonical: true })
  })

  test("two tokens can share a name, and a pair names a token by its name only when exactly one has it", () => {
    const fake = new FakeVenue()
    fake.mainnet.addToken({ name: "TWIN" }).addToken({ name: "TWIN" }).addToken({ name: "twin" })

    expect(fake.mainnet.tokens.filter((token) => token.name === "TWIN").map((token) => token.index)).toEqual([1, 2])
    expect(() => fake.mainnet.addPair({ base: "TWIN", quote: 0 })).toThrow("2 tokens named TWIN")
    expect(() => fake.mainnet.addPair({ base: "nothing", quote: 0 })).toThrow("0 tokens named nothing")
    expect(fake.mainnet.addPair({ base: "twin", quote: 1 }).pairs[0]?.tokens).toEqual([3, 1])
  })

  test("a token's EVM contract and full name are served as the venue shapes them", async () => {
    const fake = new FakeVenue()
    fake.mainnet.addToken({
      name: "EVM",
      fullName: "An EVM token",
      evmContract: { address: "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed", evm_extra_wei_decimals: 2 },
    })
    const [meta] = await spotAnswer(fake)

    expect(meta.tokens[1]).toMatchObject({
      fullName: "An EVM token",
      evmContract: { address: "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed", evm_extra_wei_decimals: 2 },
    })
  })

  test("each network answers from its own state", async () => {
    const fake = new FakeVenue()
    fake.testnet.addPair({ base: 0, quote: 0 })

    expect((await spotAnswer(fake))[0].universe).toHaveLength(0)
    expect((await spotAnswer(fake, TESTNET_HOST))[0].universe).toHaveLength(1)
  })
})
