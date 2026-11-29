import { beforeEach, describe, expect, test } from "bun:test"
import { resetPriceCache } from "../prices/cache"
import { KEYLESS_LIMIT_REASON } from "../prices/coingecko"
import {
  fund,
  INDEXED_ENV,
  KEYLESS_ENV,
  MAJOR,
  OWNER,
  SPAM,
  STABLE,
  UNLISTED,
  setupPortfolio,
} from "./read.portfolio.fixtures"

beforeEach(resetPriceCache)

/** The smallest balance of the five, so the last to be priced among those CoinGecko lists. */
const DUST = "0x6666666666666666666666666666666666666666"

const REASON = "CoinGecko prices one token per request without a key; COINGECKO_DEMO_API_KEY prices up to 100 at once"

/** What CoinGecko lists on Ethereum unless a test says otherwise: not the spam token, nor the one it has never heard of. */
const LISTED = [STABLE, MAJOR, DUST]

function setup(env: Record<string, string>, listed: readonly string[] = LISTED) {
  const rig = setupPortfolio("ethereum", env)
  fund(rig.fake, rig.services)
  rig.fake.addErc20(DUST, { symbol: "DUST", decimals: 18, balances: { [OWNER]: 1_000n } })
  rig.services.coingecko.addToken("ethereum", DUST, { usd: 1 })
  rig.services.coingecko.setCoinList(
    listed.map((address) => ({
      id: `coin-${address}`,
      name: "Listed",
      symbol: "LST",
      platforms: { ethereum: address.toLowerCase() },
    })),
  )
  rig.fake.alchemy.addTokens(
    OWNER,
    ...[STABLE, MAJOR, UNLISTED, SPAM, DUST].map((contract) => ({ contract, balance: 1n })),
  )
  return rig
}

const askedFor = (rig: ReturnType<typeof setup>) =>
  rig.services.coingecko.requestsTo("/simple/token_price/ethereum").map((request) => request.query.contract_addresses)

describe("portfolio: prices without a CoinGecko key", () => {
  test("the reason text is the one the caller was promised", () => {
    expect(KEYLESS_LIMIT_REASON).toBe(REASON)
  })

  test("a spam token with a huge raw balance is not priced ahead of the tokens CoinGecko lists", async () => {
    const rig = setup(KEYLESS_ENV)
    rig.services.coingecko.tokenLimit = 1

    const result = await rig.read({})

    expect(rig.services.coingecko.requestsTo("/simple/price")).toHaveLength(1)
    expect(rig.services.coingecko.requestsTo("/coins/list")).toHaveLength(1)
    expect(askedFor(rig)).toEqual([STABLE.toLowerCase(), MAJOR.toLowerCase(), DUST.toLowerCase()])
    const byAddress = Object.fromEntries(result.tokens.map((token) => [token.address, token]))
    expect(byAddress[STABLE]).toMatchObject({ price: { status: "priced", usd: "1" }, value_usd: "1000.00" })
    expect(byAddress[MAJOR]).toMatchObject({ price: { status: "priced", usd: "2000" }, value_usd: "3000.00" })
    expect(byAddress[DUST]).toMatchObject({ price: { status: "priced" }, value_usd: "0.00" })
    for (const address of [SPAM, UNLISTED]) {
      expect(byAddress[address]).toMatchObject({ price: { status: "not_read", reason: REASON }, value_usd: null })
    }
    expect(result.unpriced).toBe(0)
    expect(result.total_usd).toBe("8000.00")
    expect(result.not_read).toEqual(["nfts", `prices of 2 tokens: ${REASON}`])
  })

  test("within a group the balance has its decimals applied: a stable coin's 1000 outranks a major's 1.5 of larger raw size", async () => {
    const rig = setup(KEYLESS_ENV, [STABLE, MAJOR, UNLISTED, SPAM, DUST])
    rig.services.coingecko.tokenLimit = 1

    await rig.read({})

    expect(askedFor(rig)).toEqual([SPAM.toLowerCase(), STABLE.toLowerCase(), UNLISTED.toLowerCase()])
  })

  test("a coin list that cannot be read leaves the balance order and is named, never silent", async () => {
    const rig = setup(KEYLESS_ENV)
    rig.services.coingecko.tokenLimit = 1
    rig.services.coingecko.fail("list", 429)

    const result = await rig.read({})

    expect(askedFor(rig)).toEqual([SPAM.toLowerCase(), STABLE.toLowerCase(), UNLISTED.toLowerCase()])
    expect(result.not_read).toEqual([
      "nfts",
      expect.stringMatching(/^coin_list: rate_limited/),
      `prices of 2 tokens: ${REASON}`,
    ])
    expect(result.native.price.status).toBe("priced")
  })

  test("the coin list is kept for an hour, and a token priced a moment ago costs no request: a second read prices the rest", async () => {
    const rig = setup(KEYLESS_ENV)
    rig.services.coingecko.tokenLimit = 1
    await rig.read({})
    rig.services.coingecko.requests.length = 0

    const again = await rig.read({})

    expect(rig.services.coingecko.requestsTo("/coins/list")).toHaveLength(0)
    expect(askedFor(rig)).toEqual([SPAM.toLowerCase(), UNLISTED.toLowerCase()])
    expect(again.tokens.filter((token) => token.price.status === "not_read")).toHaveLength(0)
  })

  test("a rate limit without a key names the variable that lifts it", async () => {
    const { services, read } = setup(KEYLESS_ENV)
    services.coingecko.fail("token", 429)

    const result = await read({})

    const reasons = result.tokens.flatMap((token) => (token.price.status === "not_read" ? [token.price.reason] : []))
    expect(reasons).toHaveLength(5)
    expect(new Set(reasons).size).toBe(1)
    expect(reasons[0]).toContain("rate_limited")
    expect(reasons[0]).toContain("COINGECKO_DEMO_API_KEY")
  })
})

describe("portfolio: prices with a CoinGecko key", () => {
  test("all 5 tokens are priced in one request, with none left out and no coin list read", async () => {
    const { services, read } = setup(INDEXED_ENV)

    const result = await read({})

    const requests = services.coingecko.requestsTo("/simple/token_price/ethereum")
    expect(requests).toHaveLength(1)
    expect(requests[0]?.query.contract_addresses?.split(",")).toHaveLength(5)
    expect(services.coingecko.requestsTo("/coins/list")).toHaveLength(0)
    expect(result.tokens.some((token) => token.price.status === "not_read")).toBe(false)
    expect(result.unpriced).toBe(2)
    expect(result.total_usd).toBe("8000.00")
    expect(result.not_read).toEqual(["nfts"])
  })
})
