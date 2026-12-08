import { beforeEach, describe, expect, test } from "bun:test"
import { resetPriceCache } from "../prices/cache"
import { NATIVE_TRANSFER_LOG_ADDRESS } from "../chains/evm"
import { parseEvmAddress } from "./address"
import { blockHashOf } from "./testing.shapes"
import { nodeError } from "./testing.answers"
import { EMPTIED, ETHER, fund, MAJOR, OWNER, SPAM, STABLE, UNLISTED, setupPortfolio } from "./read.portfolio.fixtures"

beforeEach(resetPriceCache)

const all = [STABLE, MAJOR, UNLISTED, SPAM, EMPTIED]

describe("portfolio: from Alchemy's index", () => {
  test("native and tokens at one block, priced, sorted by value, with the unpriced marked and counted", async () => {
    const { fake, services, read } = setupPortfolio()
    fund(fake, services)
    fake.alchemy.addTokens(OWNER, ...all.map((contract) => ({ contract, balance: 1n })))

    const result = await read({ block: 90 })

    expect(result).toEqual({
      chain: "ethereum",
      address: OWNER,
      ens: null,
      block: { number: "90", hash: blockHashOf(90n) },
      source: "alchemy_index",
      coverage: null,
      native: {
        symbol: "ETH",
        amount: { raw: String(2n * ETHER), formatted: "2" },
        price: expect.objectContaining({ status: "priced", usd: "2000" }),
        value_usd: "4000.00",
      },
      tokens: [
        {
          address: MAJOR,
          symbol: "WETH",
          decimals: 18,
          amount: { raw: String(ETHER + ETHER / 2n), formatted: "1.5" },
          price: expect.objectContaining({ status: "priced", usd: "2000" }),
          value_usd: "3000.00",
        },
        {
          address: STABLE,
          symbol: "USDT",
          decimals: 6,
          amount: { raw: "1000000000", formatted: "1000" },
          price: expect.objectContaining({ status: "priced", usd: "1" }),
          value_usd: "1000.00",
        },
        {
          address: UNLISTED,
          symbol: "NEW",
          decimals: 18,
          amount: { raw: String(5n * ETHER), formatted: "5" },
          price: { status: "unpriced", source: "CoinGecko" },
          value_usd: null,
        },
        {
          address: SPAM,
          symbol: "FREE-AIRDROP",
          decimals: 18,
          amount: { raw: String(10n ** 24n), formatted: "1000000" },
          price: { status: "unpriced", source: "CoinGecko" },
          value_usd: null,
        },
      ],
      tokens_omitted: 0,
      tokens_more: false,
      zero_balances: 1,
      unpriced: 2,
      total_usd: "8000.00",
      not_read: ["nfts"],
    })
  })

  test("every balance is read at the one block, and the index's own balances are not used", async () => {
    const { fake, services, read } = setupPortfolio()
    fund(fake, services)
    fake.alchemy.addTokens(OWNER, ...all.map((contract) => ({ contract, balance: 999n })))

    await read({ block: 90 })

    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
    expect(fake.stateBlocks().length).toBeGreaterThanOrEqual(3)
  })

  test("the index is read page by page, 100 at a time, and an entry it could not read still names its contract", async () => {
    const { fake, services, read } = setupPortfolio()
    fund(fake, services)
    fake.alchemy.tokenPageSize = 2
    fake.alchemy.addTokens(
      OWNER,
      { contract: STABLE, balance: 1n },
      { contract: MAJOR, error: "execution reverted" },
      { contract: UNLISTED, balance: 1n },
      { contract: SPAM, balance: 1n },
      { contract: EMPTIED, balance: 0n },
    )

    const result = await read({})

    const pages = fake.requestsOf("alchemy_getTokenBalances")
    expect(pages.map(([owner, spec, options]) => [owner, spec, options])).toEqual([
      [OWNER, "erc20", { maxCount: 100 }],
      [OWNER, "erc20", { maxCount: 100, pageKey: "2" }],
      [OWNER, "erc20", { maxCount: 100, pageKey: "4" }],
    ])
    expect(result.tokens.map((token) => token.address)).toEqual([MAJOR, STABLE, UNLISTED, SPAM])
    expect(result.not_read).toEqual(["nfts"])
  })

  test("a page that fails keeps what was read and names the index, so fewer tokens never pass for all", async () => {
    const { fake, services, read } = setupPortfolio()
    fund(fake, services)
    fake.alchemy.tokenPageSize = 2
    fake.alchemy.addTokens(OWNER, ...all.map((contract) => ({ contract, balance: 1n })))
    fake.alchemy.failures.set("alchemy_getTokenBalances", { after: 1, answer: nodeError("index unavailable") })

    const result = await read({})

    expect(result.tokens.map((token) => token.address)).toEqual([MAJOR, STABLE])
    expect(result.not_read).toEqual(["nfts", expect.stringContaining("Alchemy's token index: upstream_error")])
  })

  test("a failure of the first page still says the index was not read", async () => {
    const { fake, services, read } = setupPortfolio()
    fund(fake, services)
    fake.alchemy.failures.set("alchemy_getTokenBalances", { after: 0, answer: nodeError("down") })
    const result = await read({})
    expect(result.tokens).toEqual([])
    expect(result.native.value_usd).toBe("4000.00")
    expect(result.not_read[1]).toContain("Alchemy's token index")
  })

  test("more than 500 contracts: 500 are read, 50 listed, and both caps say what they left out", async () => {
    const { fake, services, read } = setupPortfolio()
    const contracts = Array.from({ length: 520 }, (_, index) => `0x${(index + 0x10000).toString(16).padStart(40, "0")}`)
    for (const contract of contracts) fake.addErc20(contract, { balances: { [OWNER]: 1n } })
    fake.alchemy.addTokens(OWNER, ...contracts.map((contract) => ({ contract, balance: 1n })))
    services.coingecko.addCoin("ethereum", { usd: 2000 })

    const result = await read({})

    expect(fake.requestsOf("alchemy_getTokenBalances")).toHaveLength(5)
    expect(result.tokens).toHaveLength(50)
    expect(result.tokens_omitted).toBe(450)
    expect(result.tokens_more).toBe(true)
    expect(result.unpriced).toBe(500)
    expect(result.tokens.map((token) => token.address)).toEqual(contracts.slice(0, 50).map(parseEvmAddress))
  })

  test("tokens that did not answer balanceOf are counted, not taken for zero", async () => {
    const { fake, services, read } = setupPortfolio()
    fund(fake, services)
    fake.addContract(UNLISTED)
    fake.alchemy.addTokens(OWNER, ...all.map((contract) => ({ contract, balance: 1n })))

    const result = await read({})

    expect(result.zero_balances).toBe(1)
    expect(result.not_read).toContain("1 contracts did not answer balanceOf and are not listed")
  })

  test("the system address a chain logs native transfers from is no token: it is not asked balanceOf and not counted", async () => {
    const { fake, services, read } = setupPortfolio()
    fund(fake, services)
    fake.alchemy.addTokens(
      OWNER,
      ...[NATIVE_TRANSFER_LOG_ADDRESS, ...all].map((contract) => ({ contract, balance: 1n })),
    )

    const result = await read({})

    expect(result.tokens.map((token) => token.address)).toEqual([MAJOR, STABLE, UNLISTED, SPAM])
    expect(result.not_read).toEqual(["nfts"])
    expect(JSON.stringify(fake.requests).toLowerCase()).not.toContain(
      NATIVE_TRANSFER_LOG_ADDRESS.slice(2).toLowerCase(),
    )
  })

  test("a price that failed is not_read, not unpriced, and the total is of what was priced", async () => {
    const { fake, services, read } = setupPortfolio()
    fund(fake, services)
    fake.alchemy.addTokens(OWNER, ...all.map((contract) => ({ contract, balance: 1n })))
    services.coingecko.fail("token", 429)

    const result = await read({})

    expect(result.unpriced).toBe(0)
    expect(result.tokens.every((token) => token.price.status === "not_read")).toBe(true)
    expect(result.not_read).toEqual(["nfts", expect.stringContaining("prices of 4 tokens: rate_limited")])
    expect(result.total_usd).toBe("4000.00")
  })

  test("a token that declares no decimals is priced but has no value, and the result says so", async () => {
    const { fake, services, read } = setupPortfolio()
    fake.addErc20(STABLE, { decimals: "revert", balances: { [OWNER]: 7n } })
    services.coingecko.addToken("ethereum", STABLE, { usd: 1 })
    fake.alchemy.addTokens(OWNER, { contract: STABLE, balance: 7n })

    const result = await read({})

    expect(result.tokens[0]).toMatchObject({ decimals: null, amount: { raw: "7", formatted: null }, value_usd: null })
    expect(result.not_read).toContain("1 priced tokens declare no decimals, so their value is not computed")
  })

  test("a testnet has no prices and no total, and CoinGecko is not asked", async () => {
    const { fake, services, read } = setupPortfolio("sepolia")
    fake.setBalance(OWNER, ETHER)
    fake.addErc20(STABLE, { balances: { [OWNER]: ETHER } })
    fake.alchemy.addTokens(OWNER, { contract: STABLE, balance: 1n })

    const result = await read({})

    expect(result.native.price).toEqual({ status: "none", reason: "a testnet has no price" })
    expect(result.tokens[0]?.price).toEqual({ status: "none", reason: "a testnet has no price" })
    expect(result.total_usd).toBeNull()
    expect(result.unpriced).toBe(0)
    expect(services.coingecko.requests).toHaveLength(0)
  })

  test("a chain without an Alchemy network scans the logs instead", async () => {
    const { fake, services, read } = setupPortfolio("scroll-sepolia")
    services.coingecko.addCoin("ethereum", { usd: 1 })
    fake.setBalance(OWNER, ETHER)
    expect((await read({})).source).toBe("transfer_logs")
  })
})

describe("portfolio: the arguments", () => {
  test("blocks is a whole number from 1 to 1000000, an ENS name is resolved, and a block hash is refused", async () => {
    const { fake, read } = setupPortfolio()
    for (const blocks of [0, 1_000_001, -5, 1.5]) {
      await expect(read({ blocks })).rejects.toMatchObject({ code: "invalid_argument" })
    }
    await expect(read({ block: blockHashOf(5n) })).rejects.toMatchObject({ code: "invalid_argument" })
    fake.addEnsName("me.eth", OWNER.toLowerCase())
    expect(await read({ address: "me.eth" })).toMatchObject({ address: OWNER, ens: "me.eth" })
  })
})
