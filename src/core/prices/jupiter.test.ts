import { beforeEach, describe, expect, test } from "bun:test"
import { resetPriceCache } from "./cache"
import { JUPITER_LIMIT_REASON, jupiterPrices, KEYLESS_JUPITER_REQUESTS } from "./jupiter"
import { FakeJupiter } from "./testing"

const SOL = "So11111111111111111111111111111111111111112"
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"

beforeEach(resetPriceCache)

function setup() {
  const fake = new FakeJupiter()
  return { fake, deps: { fetch: fake.fetch, env: {} } }
}

describe("jupiterPrices", () => {
  test("a price with the liquidity behind it, the change in percent and its source, from one keyless request", async () => {
    const { fake, deps } = setup()
    fake.addToken(SOL, { usdPrice: 117.940701034589, liquidity: 981211365.6060404, priceChange24h: -1.281584448758467 })

    expect(await jupiterPrices([SOL], deps)).toEqual([
      {
        status: "priced",
        usd: "117.9407",
        change_24h_pct: -1.28,
        market_cap_usd: null,
        as_of: null,
        liquidity_usd: "981211365.61",
        source: "Jupiter",
      },
    ])
    expect(fake.requests).toHaveLength(1)
    expect(fake.requests[0]).toMatchObject({ method: "GET", host: "api.jup.ag", path: "/price/v3" })
    expect(fake.requests[0]?.query).toEqual({ ids: SOL })
    expect(Object.keys(fake.requests[0]?.headers ?? {})).not.toContain("x-api-key")
  })

  test("a thin liquidity is shown as it is, and a figure Jupiter does not give is null", async () => {
    const { fake, deps } = setup()
    fake.addToken(USDC, { usdPrice: 0.0000123 }).addToken(SOL, { usdPrice: 2, liquidity: 0 })

    const [bare, empty] = await jupiterPrices([USDC, SOL], deps)

    expect(bare).toMatchObject({ status: "priced", usd: "0.0000123", liquidity_usd: null, change_24h_pct: null })
    expect(empty).toMatchObject({ status: "priced", liquidity_usd: "0.00" })
  })

  test("a mint Jupiter leaves out is unpriced, by Jupiter", async () => {
    const { fake, deps } = setup()
    fake.addToken(SOL, { usdPrice: 100 })

    expect(await jupiterPrices([SOL, USDC], deps)).toMatchObject([
      { status: "priced" },
      { status: "unpriced", source: "Jupiter" },
    ])
  })

  test("mints are asked in their own case, and the prices come back in order", async () => {
    const { fake, deps } = setup()
    fake.addToken(USDC, { usdPrice: 1 }).addToken(SOL, { usdPrice: 2 })

    const prices = await jupiterPrices([USDC, SOL, USDC], deps)

    expect(prices.map((price) => (price.status === "priced" ? price.usd : price.status))).toEqual(["1", "2", "1"])
    expect(fake.requests[0]?.query.ids).toBe(`${USDC},${SOL}`)
  })

  test("a call makes one request of at most 50 mints; the others are not_read with the reason", async () => {
    const { fake, deps } = setup()
    const mints = Array.from({ length: 120 }, (_, index) => `Mint${index}`)
    mints.forEach((mint) => fake.addToken(mint, { usdPrice: 1 }))

    const prices = await jupiterPrices(mints, deps)

    expect(KEYLESS_JUPITER_REQUESTS).toBe(1)
    expect(fake.requests).toHaveLength(KEYLESS_JUPITER_REQUESTS)
    expect(fake.requests[0]?.query.ids?.split(",")).toHaveLength(50)
    expect(prices.slice(0, 50).every((price) => price.status === "priced")).toBe(true)
    expect(prices.slice(50).every((price) => price.status === "not_read")).toBe(true)
    expect(prices[50]).toEqual({ status: "not_read", reason: JUPITER_LIMIT_REASON })
    expect(JUPITER_LIMIT_REASON).toContain("0.5 requests a second")
  })

  test("a rate limit and a timeout are not_read, never unpriced, and are never cached", async () => {
    const { fake, deps } = setup()
    fake.addToken(SOL, { usdPrice: 10 })

    fake.fail(429)
    expect((await jupiterPrices([SOL], deps))[0]).toMatchObject({
      status: "not_read",
      reason: expect.stringContaining("rate_limited"),
    })

    fake.fail("timeout")
    expect((await jupiterPrices([SOL], { ...deps, timeoutMs: 20 }))[0]).toMatchObject({
      status: "not_read",
      reason: expect.stringContaining("did not answer"),
    })

    fake.fail(undefined)
    expect((await jupiterPrices([SOL], deps))[0]?.status).toBe("priced")
  })

  test("an entry that is no price is not_read, and so is an answer that is no list", async () => {
    const { fake, deps } = setup()
    fake.addToken(SOL, { usdPrice: -1 })
    expect((await jupiterPrices([SOL], deps))[0]).toMatchObject({ status: "not_read" })

    const broken = { fetch: async () => Response.json([1, 2]), env: {} }
    expect((await jupiterPrices([USDC], broken))[0]).toMatchObject({
      status: "not_read",
      reason: expect.stringContaining("not a list of prices"),
    })
  })

  test("answers are kept for 60 seconds, per mint", async () => {
    const { fake, deps } = setup()
    fake.addToken(SOL, { usdPrice: 1 }).addToken(USDC, { usdPrice: 2 })
    let now = 1_000_000
    const timed = { ...deps, now: () => now }

    await jupiterPrices([SOL], timed)
    now += 59_000
    await jupiterPrices([SOL], timed)
    expect(fake.requests).toHaveLength(1)

    await jupiterPrices([SOL, USDC], timed)
    expect(fake.requests[1]?.query.ids).toBe(USDC)

    now += 2_000
    await jupiterPrices([SOL], timed)
    expect(fake.requests).toHaveLength(3)
  })
})
