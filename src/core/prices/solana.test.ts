import { beforeEach, describe, expect, test } from "bun:test"
import { combineFetch } from "../http/testing"
import { COINGECKO_KEY_VARIABLE } from "../rpc/providers"
import { resetPriceCache } from "./cache"
import { JUPITER_LIMIT_REASON } from "./jupiter"
import { solanaCoinPrice, solanaTokenPrices, WRAPPED_SOL_MINT } from "./solana"
import { COINGECKO_HOST, FakeCoinGecko, FakeJupiter, JUPITER_HOST } from "./testing"
import type { Price } from "./schema"

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
const MEME = "9wK8yN6iz1ie5kEJkvZCTxyN1x5sTdNfx8yeMY8Ebonk"
const GHOST = "GhostMint1111111111111111111111111111111111"

beforeEach(resetPriceCache)

function setup(env: Record<string, string> = {}) {
  const coingecko = new FakeCoinGecko()
  const jupiter = new FakeJupiter()
  const unknown = async () => {
    throw new Error("a host the test did not name")
  }
  const fetch = combineFetch({ [COINGECKO_HOST]: coingecko.fetch, [JUPITER_HOST]: jupiter.fetch }, unknown)
  return { coingecko, jupiter, deps: { fetch, env } }
}

const summary = (price: Price | undefined) =>
  price === undefined ? undefined : `${price.status}${"source" in price ? `:${price.source}` : ""}`

describe("solanaTokenPrices", () => {
  test("CoinGecko's price is used where it has one, with no request to Jupiter", async () => {
    const { coingecko, jupiter, deps } = setup()
    coingecko.addToken("solana", USDC, { usd: 1, marketCap: 3e10 })

    const [price] = await solanaTokenPrices([USDC], deps)

    expect(price).toMatchObject({ status: "priced", usd: "1", source: "CoinGecko", liquidity_usd: null })
    expect(coingecko.requests[0]?.path).toBe("/api/v3/simple/token_price/solana")
    expect(coingecko.requests[0]?.query.contract_addresses).toBe(USDC)
    expect(jupiter.requests).toHaveLength(0)
  })

  test("Jupiter prices what CoinGecko does not, in the input order, each naming its source, with the liquidity shown", async () => {
    const { coingecko, jupiter, deps } = setup({ [COINGECKO_KEY_VARIABLE]: "cg-demo-0123456789" })
    coingecko.addToken("solana", USDC, { usd: 1 }).addToken("solana", MEME, { usd: 5 })
    jupiter.addToken(BONK, { usdPrice: 0.00002, liquidity: 12_345.678, priceChange24h: 4.5 })

    const prices = await solanaTokenPrices([BONK, USDC, GHOST, MEME], deps)

    expect(prices.map(summary)).toEqual(["priced:Jupiter", "priced:CoinGecko", "unpriced:Jupiter", "priced:CoinGecko"])
    expect(prices[0]).toMatchObject({ usd: "0.00002", liquidity_usd: "12345.68", change_24h_pct: 4.5 })
    expect(jupiter.requests).toHaveLength(1)
    expect(jupiter.requests[0]?.query.ids).toBe(`${BONK},${GHOST}`)
  })

  test("a mint the keyless limit leaves out is priced by Jupiter, and one CoinGecko did price keeps its price", async () => {
    const { coingecko, jupiter, deps } = setup()
    coingecko.tokenLimit = 1
    const mints = [USDC, BONK, MEME, GHOST, "Another11111111111111111111111111111111111"]
    coingecko.addToken("solana", USDC, { usd: 1 })
    mints.slice(1).forEach((mint, index) => jupiter.addToken(mint, { usdPrice: index + 2, liquidity: 1_000_000 }))

    const prices = await solanaTokenPrices(mints, deps)

    expect(coingecko.requests).toHaveLength(3)
    expect(prices.map(summary)).toEqual([
      "priced:CoinGecko",
      "priced:Jupiter",
      "priced:Jupiter",
      "priced:Jupiter",
      "priced:Jupiter",
    ])
    expect(jupiter.requests).toHaveLength(1)
    expect(jupiter.requests[0]?.query.ids?.split(",")).toEqual(mints.slice(1))
  })

  test("a mint both sources failed for is not_read with both failures; a mint only one failed for is never unpriced", async () => {
    const { coingecko, jupiter, deps } = setup()
    coingecko.fail("token", 429)
    jupiter.fail(429)

    const [both] = await solanaTokenPrices([BONK], deps)
    expect(both).toMatchObject({ status: "not_read" })
    const reason = both?.status === "not_read" ? both.reason : ""
    expect(reason).toMatch(/^rate_limited: CoinGecko .*; rate_limited: Jupiter /)

    resetPriceCache()
    jupiter.fail(undefined)
    const [onlyCoinGecko] = await solanaTokenPrices([BONK], deps)
    expect(onlyCoinGecko).toMatchObject({ status: "not_read", reason: expect.stringContaining("CoinGecko") })
    expect(JSON.stringify(onlyCoinGecko)).not.toContain("Jupiter")

    resetPriceCache()
    coingecko.fail("token", undefined)
    jupiter.fail(429)
    const [onlyJupiter] = await solanaTokenPrices([BONK], deps)
    expect(onlyJupiter).toMatchObject({ status: "not_read", reason: expect.stringContaining("Jupiter") })
    expect(JSON.stringify(onlyJupiter)).not.toContain("CoinGecko")

    resetPriceCache()
    jupiter.fail(undefined)
    expect((await solanaTokenPrices([BONK], deps))[0]).toMatchObject({ status: "unpriced", source: "Jupiter" })
  })

  test("CoinGecko failing, Jupiter pricing it is Jupiter's price; Jupiter leaving it out is not read as no price", async () => {
    const { coingecko, jupiter, deps } = setup()
    coingecko.fail("token", 429)
    jupiter.addToken(BONK, { usdPrice: 3 })

    const [priced, left] = await solanaTokenPrices([BONK, MEME], deps)

    expect(summary(priced)).toBe("priced:Jupiter")
    expect(left).toMatchObject({ status: "not_read", reason: expect.stringContaining("rate_limited: CoinGecko") })
  })

  test("past Jupiter's one request the mints are not_read with the reasons of both", async () => {
    const { coingecko, jupiter, deps } = setup()
    coingecko.fail("token", 429)
    const mints = Array.from({ length: 51 }, (_, index) => `Mint${index}`)
    mints.forEach((mint) => jupiter.addToken(mint, { usdPrice: 1 }))

    const prices = await solanaTokenPrices(mints, deps)

    expect(prices.slice(0, 50).every((price) => price.status === "priced")).toBe(true)
    expect(prices[50]).toMatchObject({ status: "not_read", reason: expect.stringContaining(JUPITER_LIMIT_REASON) })
  })

  test("no mints is no request, and a mint given twice is priced twice", async () => {
    const { coingecko, jupiter, deps } = setup()
    expect(await solanaTokenPrices([], deps)).toEqual([])
    jupiter.addToken(BONK, { usdPrice: 3 })

    const prices = await solanaTokenPrices([BONK, BONK], deps)

    expect(prices).toHaveLength(2)
    expect(prices[0]).toEqual(prices[1])
    expect(coingecko.requests).toHaveLength(1)
    expect(jupiter.requests).toHaveLength(1)
  })
})

describe("solanaCoinPrice", () => {
  test("SOL is CoinGecko's solana coin", async () => {
    const { coingecko, jupiter, deps } = setup()
    coingecko.addCoin("solana", { usd: 150, marketCap: 7e10 })

    expect(await solanaCoinPrice(deps)).toMatchObject({ status: "priced", usd: "150", source: "CoinGecko" })
    expect(coingecko.requests[0]?.query.ids).toBe("solana")
    expect(jupiter.requests).toHaveLength(0)
  })

  test("when CoinGecko fails or has none, Jupiter's price of wrapped SOL stands in, naming Jupiter", async () => {
    const { coingecko, jupiter, deps } = setup()
    jupiter.addToken(WRAPPED_SOL_MINT, { usdPrice: 148, liquidity: 9e8 })
    coingecko.fail("price", 429)

    expect(await solanaCoinPrice(deps)).toMatchObject({
      status: "priced",
      usd: "148",
      source: "Jupiter",
      liquidity_usd: "900000000.00",
    })
    expect(jupiter.requests[0]?.query.ids).toBe(WRAPPED_SOL_MINT)

    resetPriceCache()
    coingecko.fail("price", undefined)
    expect(await solanaCoinPrice(deps)).toMatchObject({ status: "priced", source: "Jupiter" })
  })

  test("with neither it is not_read when a source failed, and unpriced only when both answered without one", async () => {
    const { coingecko, jupiter, deps } = setup()
    expect(await solanaCoinPrice(deps)).toMatchObject({ status: "unpriced" })

    resetPriceCache()
    coingecko.fail("price", 429)
    jupiter.fail("timeout")
    expect(await solanaCoinPrice({ ...deps, timeoutMs: 20 })).toMatchObject({ status: "not_read" })
  })
})
