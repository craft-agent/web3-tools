import { beforeEach, describe, expect, test } from "bun:test"
import { resetPriceCache } from "./cache"
import { listedAddresses, searchCoins } from "./coingecko.search"
import { FakeCoinGecko, type FakeCoin } from "./testing"

beforeEach(resetPriceCache)

const USDC: FakeCoin = {
  id: "usd-coin",
  name: "USDC",
  symbol: "USDC",
  rank: 6,
  platforms: {
    ethereum: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    base: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  },
}

function setup(coins: FakeCoin[]) {
  const fake = new FakeCoinGecko()
  fake.addSearch("usdc", coins).setCoinList(coins)
  for (const [index, coin] of coins.entries()) fake.addCoin(coin.id, { usd: index + 1 })
  return { fake, deps: { fetch: fake.fetch, env: {} } }
}

describe("searchCoins", () => {
  test("exact symbol matches come first, then by market cap rank, and the price and platforms are read", async () => {
    const coins: FakeCoin[] = [
      { id: "wintermute-usdc-select", name: "Wintermute USDC Select", symbol: "ARMUSDCS", rank: 451 },
      { id: "usdc-fork", name: "Fork", symbol: "USDC", rank: 900 },
      USDC,
      { id: "unranked", name: "Unranked", symbol: "UNR" },
    ]
    const { fake, deps } = setup(coins)

    const result = await searchCoins("usdc", deps)

    expect(result.candidates.map((candidate) => candidate.id)).toEqual([
      "usd-coin",
      "usdc-fork",
      "wintermute-usdc-select",
      "unranked",
    ])
    expect(result.candidates[0]).toMatchObject({
      name: "USDC",
      symbol: "USDC",
      market_cap_rank: 6,
      platforms: USDC.platforms,
      price: { status: "priced", usd: "3", source: "CoinGecko" },
    })
    expect(result.candidates[3]?.market_cap_rank).toBeNull()
    expect(result.omitted).toBe(0)
    expect(result.platformsNotRead).toBeNull()
    expect(fake.requestsTo("/search")[0]?.query).toEqual({ query: "usdc" })
    expect(fake.requestsTo("/coins/list")[0]?.query).toEqual({ include_platform: "true" })
    expect(fake.requestsTo("/simple/price")).toHaveLength(1)
  })

  test("at most 5 candidates are listed, the rest counted", async () => {
    const coins = Array.from({ length: 8 }, (_, index) => ({
      id: `coin-${index}`,
      name: `Coin ${index}`,
      symbol: "USDC",
      rank: index + 1,
    }))
    const { fake, deps } = setup(coins)

    const result = await searchCoins("USDC", deps)

    expect(result.candidates.map((candidate) => candidate.id)).toEqual(coins.slice(0, 5).map((coin) => coin.id))
    expect(result.omitted).toBe(3)
    expect(fake.requestsTo("/simple/price")[0]?.query.ids).toBe("coin-0,coin-1,coin-2,coin-3,coin-4")
  })

  test("the coin list is kept for an hour", async () => {
    const { fake, deps } = setup([USDC])
    let now = 0
    const timed = { ...deps, now: () => now }

    await searchCoins("usdc", timed)
    now += 59 * 60_000
    await searchCoins("usdc", timed)
    expect(fake.requestsTo("/coins/list")).toHaveLength(1)

    now += 2 * 60_000
    await searchCoins("usdc", timed)
    expect(fake.requestsTo("/coins/list")).toHaveLength(2)
  })

  test("a coin list that failed leaves the platforms empty and says so; the prices are still read", async () => {
    const { fake, deps } = setup([USDC])
    fake.fail("list", 429)

    const result = await searchCoins("usdc", deps)

    expect(result.candidates[0]).toMatchObject({ platforms: {}, price: { status: "priced" } })
    expect(result.platformsNotRead).toContain("rate_limited")
  })

  test("a failed search throws, since no candidates would read as none", async () => {
    const { fake, deps } = setup([USDC])
    fake.fail("search", 429)
    await expect(searchCoins("usdc", deps)).rejects.toMatchObject({ code: "rate_limited" })
  })

  test("a search that finds nothing asks for nothing more", async () => {
    const { fake, deps } = setup([])
    expect(await searchCoins("usdc", deps)).toEqual({ candidates: [], omitted: 0, platformsNotRead: null })
    expect(fake.requests).toHaveLength(1)
  })

  test("a price that failed is not_read in its candidate, and does not fail the search", async () => {
    const { fake, deps } = setup([USDC])
    fake.fail("price", 429)
    const result = await searchCoins("usdc", deps)
    expect(result.candidates[0]?.price).toMatchObject({ status: "not_read" })
  })
})

describe("listedAddresses", () => {
  const MIXED = "0xA0B86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
  const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"

  function listed() {
    const { fake, deps } = setup([])
    fake.setCoinList([{ id: "usd-coin", name: "USDC", symbol: "USDC", platforms: { ethereum: MIXED, solana: MINT } }])
    return { fake, deps }
  }

  test("addresses are lowercase, and a case-sensitive platform keeps them as CoinGecko writes them", async () => {
    const { deps } = listed()

    expect(await listedAddresses("ethereum", deps)).toEqual(new Set([MIXED.toLowerCase()]))
    expect(await listedAddresses("solana", deps, { caseSensitive: true })).toEqual(new Set([MINT]))
    expect(await listedAddresses("ethereum", deps, { caseSensitive: true })).toEqual(new Set([MIXED]))
    expect(await listedAddresses("nowhere", deps)).toEqual(new Set())
  })

  test("the list is read once for both", async () => {
    const { fake, deps } = listed()
    await listedAddresses("ethereum", deps)
    await listedAddresses("solana", deps, { caseSensitive: true })
    expect(fake.requestsTo("/coins/list")).toHaveLength(1)
  })
})
