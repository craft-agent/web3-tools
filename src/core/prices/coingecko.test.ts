import { beforeEach, describe, expect, test } from "bun:test"
import { COINGECKO_KEY_VARIABLE } from "../rpc/providers"
import { resetPriceCache } from "./cache"
import { coinPrices, KEYLESS_LIMIT_REASON, KEYLESS_TOKEN_REQUESTS, tokenPrices } from "./coingecko"
import { FAKE_UPDATED_AT, FakeCoinGecko } from "./testing"

const CREDENTIAL = "cg-demo-0123456789"
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"

beforeEach(resetPriceCache)

function setup(env: Record<string, string> = {}) {
  const fake = new FakeCoinGecko()
  return { fake, deps: { fetch: fake.fetch, env } }
}

describe("coinPrices", () => {
  test("a price with its market cap, 24 hour change and the time CoinGecko gives, and its source", async () => {
    const { fake, deps } = setup()
    fake.addCoin("ethereum", { usd: 1649.73, marketCap: 201761088976.6627, change: -0.23734611697524916 })

    expect(await coinPrices(["ethereum"], deps)).toEqual([
      {
        status: "priced",
        usd: "1649.73",
        change_24h_pct: -0.24,
        market_cap_usd: "201761088976.66",
        as_of: "2023-11-14T22:13:20Z",
        liquidity_usd: null,
        source: "CoinGecko",
      },
    ])
    expect(fake.requests).toHaveLength(1)
    expect(fake.requests[0]?.path).toBe("/api/v3/simple/price")
    expect(fake.requests[0]?.query).toEqual({
      ids: "ethereum",
      vs_currencies: "usd",
      include_market_cap: "true",
      include_24hr_change: "true",
      include_last_updated_at: "true",
    })
  })

  test("a figure CoinGecko does not give is null, and an id it knows nothing of is unpriced", async () => {
    const { fake, deps } = setup()
    fake.addCoin("bare", { usd: 2, updatedAt: FAKE_UPDATED_AT })

    const [bare, unknown] = await coinPrices(["bare", "no-such-coin"], deps)

    expect(bare).toMatchObject({ status: "priced", change_24h_pct: null, market_cap_usd: null })
    expect(unknown).toEqual({ status: "unpriced", source: "CoinGecko" })
  })

  test("a rate limit and a timeout are not_read, never unpriced, and are never cached", async () => {
    const { fake, deps } = setup()
    fake.addCoin("ethereum", { usd: 10 })

    fake.fail("price", 429)
    const [limited] = await coinPrices(["ethereum"], deps)
    expect(limited).toMatchObject({ status: "not_read", reason: expect.stringContaining("rate_limited") })

    fake.fail("price", "timeout")
    const [slow] = await coinPrices(["ethereum"], { ...deps, timeoutMs: 20 })
    expect(slow).toMatchObject({ status: "not_read", reason: expect.stringContaining("did not answer") })

    fake.fail("price", undefined)
    expect((await coinPrices(["ethereum"], deps))[0]?.status).toBe("priced")
  })

  test("the key goes in its header and nowhere else", async () => {
    const { fake, deps } = setup({ [COINGECKO_KEY_VARIABLE]: CREDENTIAL })
    fake.addCoin("ethereum", { usd: 10 })
    fake.accepts = CREDENTIAL

    expect((await coinPrices(["ethereum"], deps))[0]?.status).toBe("priced")

    const [request] = fake.requests
    expect(request?.headers["x-cg-demo-api-key"]).toBe(CREDENTIAL)
    expect(request?.url).not.toContain(CREDENTIAL)
  })

  test("without a key no key header is sent", async () => {
    const { fake, deps } = setup()
    fake.addCoin("ethereum", { usd: 10 })
    await coinPrices(["ethereum"], deps)
    expect(fake.requests[0]?.headers).not.toHaveProperty("x-cg-demo-api-key")
  })

  test("a refused key is not_read as unauthenticated", async () => {
    const { fake, deps } = setup({ [COINGECKO_KEY_VARIABLE]: CREDENTIAL })
    fake.accepts = "another"
    expect((await coinPrices(["ethereum"], deps))[0]).toMatchObject({
      status: "not_read",
      reason: expect.stringContaining("unauthenticated"),
    })
  })

  test("answers are kept for 60 seconds, per id", async () => {
    const { fake, deps } = setup()
    fake.addCoin("ethereum", { usd: 10 }).addCoin("bitcoin", { usd: 20 })
    let now = 1_000_000
    const timed = { ...deps, now: () => now }

    await coinPrices(["ethereum"], timed)
    now += 59_000
    await coinPrices(["ethereum"], timed)
    expect(fake.requests).toHaveLength(1)

    await coinPrices(["ethereum", "bitcoin"], timed)
    expect(fake.requests).toHaveLength(2)
    expect(fake.requests[1]?.query.ids).toBe("bitcoin")

    now += 2_000
    await coinPrices(["ethereum"], timed)
    expect(fake.requests).toHaveLength(3)
  })
})

describe("tokenPrices", () => {
  test("addresses go lowercase in the request, and the reply is matched back in any case", async () => {
    const { fake, deps } = setup({ [COINGECKO_KEY_VARIABLE]: CREDENTIAL })
    fake.addToken("ethereum", USDC, { usd: 0.999746, updatedAt: FAKE_UPDATED_AT })

    const [price] = await tokenPrices("ethereum", [USDC], deps)

    expect(price).toMatchObject({ status: "priced", usd: "0.999746", as_of: "2023-11-14T22:13:20Z" })
    expect(fake.requests[0]?.path).toBe("/api/v3/simple/token_price/ethereum")
    expect(fake.requests[0]?.query).toMatchObject({
      contract_addresses: USDC.toLowerCase(),
      vs_currencies: "usd",
      include_last_updated_at: "true",
      include_market_cap: "true",
      include_24hr_change: "true",
    })
  })

  test("with a key at most 100 addresses go in a request, and the prices come back in order", async () => {
    const { fake, deps } = setup({ [COINGECKO_KEY_VARIABLE]: CREDENTIAL })
    const addresses = Array.from({ length: 230 }, (_, index) => `0x${(index + 1).toString(16).padStart(40, "0")}`)
    addresses.forEach((address, index) => fake.addToken("base", address, { usd: index + 1 }))

    const prices = await tokenPrices("base", addresses, deps)

    expect(fake.requests.map((request) => request.query.contract_addresses?.split(",").length)).toEqual([100, 100, 30])
    expect(prices.map((price) => (price.status === "priced" ? price.usd : price.status))).toEqual(
      addresses.map((_, index) => String(index + 1)),
    )
  })

  test("without a key a call makes at most 3 token requests; the addresses beyond are not_read with the reason, and cached ones cost none", async () => {
    const { fake, deps } = setup()
    fake.tokenLimit = 1
    const addresses = Array.from({ length: 5 }, (_, index) => `0x${(index + 1).toString(16).padStart(40, "0")}`)
    addresses.forEach((address, index) => fake.addToken("base", address, { usd: index + 1 }))

    const first = await tokenPrices("base", addresses, deps)

    expect(first.map((price) => price.status)).toEqual(["priced", "priced", "priced", "not_read", "not_read"])
    expect(first[3]).toEqual({ status: "not_read", reason: KEYLESS_LIMIT_REASON })
    expect(fake.requests).toHaveLength(KEYLESS_TOKEN_REQUESTS)

    const second = await tokenPrices("base", addresses, deps)

    expect(second.map((price) => price.status)).toEqual(["priced", "priced", "priced", "priced", "priced"])
    expect(fake.requests).toHaveLength(KEYLESS_TOKEN_REQUESTS + 2)
  })

  test("the limit of keyless requests is for tokens only: coin prices are not held to it", async () => {
    const { fake, deps } = setup()
    const ids = Array.from({ length: 5 }, (_, index) => `coin-${index}`)
    ids.forEach((id) => fake.addCoin(id, { usd: 1 }))
    expect((await coinPrices(ids, deps)).every((price) => price.status === "priced")).toBe(true)
  })

  test("a rate limit names the variable that lifts it only when no key is set", async () => {
    const keyless = setup()
    keyless.fake.fail("price", 429)
    const [limited] = await coinPrices(["ethereum"], keyless.deps)
    expect(limited).toMatchObject({ status: "not_read", reason: expect.stringContaining(COINGECKO_KEY_VARIABLE) })

    resetPriceCache()
    const keyed = setup({ [COINGECKO_KEY_VARIABLE]: CREDENTIAL })
    keyed.fake.fail("price", 429)
    const [refused] = await coinPrices(["ethereum"], keyed.deps)
    expect(refused).toMatchObject({ status: "not_read", reason: expect.stringContaining("rate_limited") })
    expect(JSON.stringify(refused)).not.toContain(`Set ${COINGECKO_KEY_VARIABLE}`)
  })

  test("without a key one address goes in a request, as CoinGecko's keyless tier takes", async () => {
    const { fake, deps } = setup()
    fake.tokenLimit = 1
    fake.addToken("base", USDC, { usd: 1 })

    const prices = await tokenPrices("base", [USDC, "0x0000000000000000000000000000000000000002"], deps)

    expect(prices.map((price) => price.status)).toEqual(["priced", "unpriced"])
    expect(fake.requests).toHaveLength(2)
  })

  test("after a rate limit the batches left are not asked, and are not_read", async () => {
    const { fake, deps } = setup()
    fake.fail("token", 429)

    const prices = await tokenPrices("base", [USDC, "0x0000000000000000000000000000000000000002"], deps)

    expect(prices.every((price) => price.status === "not_read")).toBe(true)
    expect(fake.requests).toHaveLength(1)
  })

  test("an address given twice is asked once and answered twice", async () => {
    const { fake, deps } = setup()
    fake.addToken("base", USDC, { usd: 1 })
    const prices = await tokenPrices("base", [USDC, USDC.toLowerCase()], deps)
    expect(prices).toHaveLength(2)
    expect(prices[0]).toEqual(prices[1])
  })

  test("the same address on another platform is another price", async () => {
    const { fake, deps } = setup()
    fake.addToken("base", USDC, { usd: 1 }).addToken("arbitrum-one", USDC, { usd: 2 })
    expect((await tokenPrices("base", [USDC], deps))[0]).toMatchObject({ usd: "1" })
    expect((await tokenPrices("arbitrum-one", [USDC], deps))[0]).toMatchObject({ usd: "2" })
  })

  test("a case-sensitive platform is asked in the addresses' own case and the reply is matched exactly", async () => {
    const { fake, deps } = setup({ [COINGECKO_KEY_VARIABLE]: CREDENTIAL })
    fake.addToken("solana", SOLANA_USDC, { usd: 1, updatedAt: FAKE_UPDATED_AT })

    const prices = await tokenPrices("solana", [SOLANA_USDC, SOLANA_USDC.toLowerCase()], deps, { caseSensitive: true })

    expect(prices.map((price) => price.status)).toEqual(["priced", "unpriced"])
    expect(fake.requests).toHaveLength(1)
    expect(fake.requests[0]?.path).toBe("/api/v3/simple/token_price/solana")
    expect(fake.requests[0]?.query.contract_addresses).toBe(`${SOLANA_USDC},${SOLANA_USDC.toLowerCase()}`)
  })

  test("without the option the same addresses are lowercased, so a case-sensitive platform finds nothing", async () => {
    const { fake, deps } = setup({ [COINGECKO_KEY_VARIABLE]: CREDENTIAL })
    fake.addToken("solana", SOLANA_USDC, { usd: 1 })

    expect((await tokenPrices("solana", [SOLANA_USDC], deps))[0]?.status).toBe("unpriced")
    expect(fake.requests[0]?.query.contract_addresses).toBe(SOLANA_USDC.toLowerCase())
  })
})
