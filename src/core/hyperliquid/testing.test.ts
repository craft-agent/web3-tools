import { describe, expect, test } from "bun:test"
import { isAbortError } from "../errors"
import { rejection } from "../rpc/client.fixtures"
import { FakeVenue, INFO_HANDLERS, UNKNOWN_NAME, type FakeInfoHandler } from "./testing"

const MAINNET_HOST = "api.hyperliquid.xyz"
const TESTNET_HOST = "api.hyperliquid-testnet.xyz"
const TOKEN_ID_SHAPE = /^0x[0-9a-f]{32}$/

function post(fake: FakeVenue, host: string, body: unknown, path = "/info", signal?: AbortSignal): Promise<Response> {
  const text = typeof body === "string" ? body : JSON.stringify(body)
  return fake.fetch(`https://${host}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: text,
    ...(signal ? { signal } : {}),
  })
}

describe("FakeVenue answers", () => {
  test("starts each network with the own dex and a few markets, and USDC as token 0 with the venue's id shape", async () => {
    const fake = new FakeVenue()
    const dexs = (await (await post(fake, MAINNET_HOST, { type: "perpDexs" })).json()) as unknown[]
    const metas = (await (await post(fake, MAINNET_HOST, { type: "allPerpMetas" })).json()) as { universe: unknown[] }[]
    const spot = (await (await post(fake, MAINNET_HOST, { type: "spotMeta" })).json()) as {
      tokens: { name: string; index: number; tokenId: string }[]
    }

    expect(dexs).toEqual([null])
    expect(metas).toHaveLength(1)
    expect(metas[0]?.universe.length).toBeGreaterThan(1)
    expect(spot.tokens[0]).toMatchObject({ name: "USDC", index: 0 })
    expect(spot.tokens[0]?.tokenId).toMatch(TOKEN_ID_SHAPE)
  })

  test("each network answers from its own state", async () => {
    const fake = new FakeVenue()
    fake.testnet.addDex({ name: "abc", markets: ["ONE"] }).addToken({ name: "TEST", index: 9 })

    const mainnet = (await (await post(fake, MAINNET_HOST, { type: "perpDexs" })).json()) as unknown[]
    const testnet = (await (await post(fake, TESTNET_HOST, { type: "perpDexs" })).json()) as unknown[]
    expect(mainnet).toHaveLength(1)
    expect(testnet).toHaveLength(2)
    expect(testnet[1]).toMatchObject({ name: "abc", fullName: "abc dex" })
  })

  test("a builder dex's markets carry its prefix unless one is added verbatim, and token indexes need not be positions", () => {
    const fake = new FakeVenue()
    fake.mainnet
      .addDex({ name: "xyz", markets: ["GOLD", { name: "SILVER", delisted: true }, { name: "RAW", verbatim: true }] })
      .addToken({ name: "ODD", index: 360 })

    expect(fake.mainnet.dexs[1]?.markets.map((market) => market.name)).toEqual(["xyz:GOLD", "xyz:SILVER", "RAW"])
    expect(fake.mainnet.dexs[1]?.markets[1]?.isDelisted).toBe(true)
    expect(fake.mainnet.tokens.map((token) => token.index)).toEqual([0, 360])
  })
})

describe("FakeVenue behaves like the venue's failures", () => {
  test("400 for a body that is not JSON, with a text body", async () => {
    const response = await post(new FakeVenue(), MAINNET_HOST, "{not json")

    expect(response.status).toBe(400)
    expect(await response.text()).not.toBe("")
  })

  test("422 for no type, an unknown type or a missing field, with a text body", async () => {
    const needsCoin: Record<string, FakeInfoHandler> = {
      ...INFO_HANDLERS,
      candles: { required: ["coin"], answer: () => ({ json: [] }) },
    }
    const fake = new FakeVenue(needsCoin)
    for (const body of [{}, [], { type: "nothing" }, { type: "candles" }]) {
      const response = await post(fake, MAINNET_HOST, body)
      expect(response.status).toBe(422)
      expect(await response.text()).toContain("Failed")
    }
    expect((await post(fake, MAINNET_HOST, { type: "candles", coin: "BTC" })).status).toBe(200)
  })

  test("500 with null for an unknown name, as a handler answers it", async () => {
    const unknownCoin: Record<string, FakeInfoHandler> = { book: { answer: () => UNKNOWN_NAME } }
    const response = await post(new FakeVenue(unknownCoin), TESTNET_HOST, { type: "book" })

    expect(response.status).toBe(500)
    expect(await response.json()).toBeNull()
  })

  test("404 for another path or host, and 405 for a GET of /info", async () => {
    const fake = new FakeVenue()

    expect((await post(fake, MAINNET_HOST, { type: "perpDexs" }, "/exchange")).status).toBe(404)
    expect((await post(fake, "api.example.invalid", { type: "perpDexs" })).status).toBe(404)
    expect((await fake.fetch(`https://${MAINNET_HOST}/info`, { method: "GET" })).status).toBe(405)
    expect((await fake.fetch(`https://${MAINNET_HOST}/other`, { method: "GET" })).status).toBe(404)
  })
})

describe("FakeVenue records and injects", () => {
  test("records the network, type and body of every request, those it refused too", async () => {
    const fake = new FakeVenue()
    await post(fake, MAINNET_HOST, { type: "perpDexs" })
    await post(fake, TESTNET_HOST, { type: "other", field: 1 })
    await post(fake, "api.example.invalid", "{bad")

    expect(fake.requests.map((request) => [request.network, request.type, request.body])).toEqual([
      ["mainnet", "perpDexs", { type: "perpDexs" }],
      ["testnet", "other", { type: "other", field: 1 }],
      [undefined, undefined, "{bad"],
    ])
  })

  test("an injection answers one type of one network, each time or once", async () => {
    const fake = new FakeVenue()
    fake.inject("testnet", "perpDexs", { status: 429, headers: { "retry-after": "3" } }, { once: true })
    fake.inject("mainnet", "perpDexs", { json: { wrong: "shape" } })

    const limited = await post(fake, TESTNET_HOST, { type: "perpDexs" })
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("3")
    expect((await post(fake, TESTNET_HOST, { type: "perpDexs" })).status).toBe(200)
    expect((await post(fake, TESTNET_HOST, { type: "spotMeta" })).status).toBe(200)
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await (await post(fake, MAINNET_HOST, { type: "perpDexs" })).json()).toEqual({ wrong: "shape" })
    }
  })

  test("a timeout never answers, but ends with the caller's abort", async () => {
    const fake = new FakeVenue().inject("mainnet", "perpDexs", "timeout")
    const controller = new AbortController()
    const pending = rejection(post(fake, MAINNET_HOST, { type: "perpDexs" }, "/info", controller.signal))
    controller.abort()

    expect(isAbortError(await pending)).toBe(true)
  })
})
