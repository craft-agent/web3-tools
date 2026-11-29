import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { resetPriceCache } from "../prices/cache"
import { MAX_MINTS_READ } from "./read.portfolio.holdings"
import { EMPTIED, fund, MEME, OWNER, setupHoldings, SOL, SPAM, STABLE } from "./read.holdings.fixtures"
import { testAddress } from "./testing"

beforeEach(resetPriceCache)

const NOT_PRICED = { status: "unpriced", source: "Jupiter" } as const

function setup() {
  const rig = setupHoldings()
  return {
    ...rig,
    read: async (args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "portfolio", owner: OWNER, ...args })).portfolio!,
  }
}

/** Gives `OWNER` 2 SOL at $150, 1000 STABLE at $1 from CoinGecko and 5 MEME at $2 from Jupiter. */
function fundAndPrice(rig: ReturnType<typeof setup>) {
  fund(rig.cluster)
  rig.coingecko.addCoin("solana", { usd: 150 }).addToken("solana", STABLE, { usd: 1 })
  rig.jupiter.addToken(MEME, { usdPrice: 2, liquidity: 50_000 })
}

describe("portfolio: SOL and tokens", () => {
  test("the balance and each token with its label, price and value, the largest first, and the total of what is priced", async () => {
    const rig = setup()
    fundAndPrice(rig)

    const result = await rig.read()

    expect(result).toMatchObject({
      chain: "solana",
      owner: OWNER,
      slot: { slot: "2000", slots: null },
      native: {
        amount: { raw: "2000000000", formatted: "2" },
        price: { status: "priced", usd: "150", source: "CoinGecko" },
        value_usd: "300.00",
      },
      tokens_omitted: 0,
      zero_balances: 0,
      unpriced: 0,
      total_usd: "1310.00",
      not_read: [expect.stringContaining("Compressed NFTs")],
    })
    expect(result.tokens).toEqual([
      {
        mint: STABLE,
        label: { name: "Stable Dollar", symbol: "USDS", source: "metaplex" },
        decimals: 6,
        accounts: 1,
        amount: { raw: "1000000000", formatted: "1000" },
        price: expect.objectContaining({ status: "priced", usd: "1", source: "CoinGecko" }),
        value_usd: "1000.00",
      },
      {
        mint: MEME,
        label: { name: "Meme Coin", symbol: "MEME", source: "metaplex" },
        decimals: 9,
        accounts: 1,
        amount: { raw: "5000000000", formatted: "5" },
        price: expect.objectContaining({ status: "priced", usd: "2", source: "Jupiter", liquidity_usd: "50000.00" }),
        value_usd: "10.00",
      },
    ])
  })

  test("prices are asked once for all the tokens, and Jupiter only for what CoinGecko did not price", async () => {
    const rig = setup()
    fundAndPrice(rig)

    await rig.read()

    expect(rig.coingecko.requestsTo("/simple/token_price/solana")).toHaveLength(1)
    expect(
      rig.coingecko.requestsTo("/simple/token_price/solana")[0]?.query.contract_addresses?.split(",").sort(),
    ).toEqual([MEME, STABLE].sort())
    expect(rig.jupiter.requests).toHaveLength(1)
    expect(rig.jupiter.requests[0]?.query.ids).toBe(MEME)
  })

  test("the token accounts of one mint are summed, under both token programs, and a mint held none of is dropped and counted", async () => {
    const rig = setup()
    fundAndPrice(rig)
    rig.cluster.addTokenAccount(testAddress(50), STABLE, OWNER, { amount: 500_000_000n })
    rig.cluster.addMint(EMPTIED)
    rig.cluster.addAssociatedTokenAccount(OWNER, EMPTIED)
    rig.cluster.addTokenAccount(testAddress(51), EMPTIED, OWNER)
    const t22 = testAddress(52)
    rig.cluster.addMint(t22, { program: SOLANA_PROGRAMS.token2022Program, decimals: 2 })
    rig.cluster.addAssociatedTokenAccount(OWNER, t22, { amount: 12_345n })

    const result = await rig.read()

    expect(result.tokens.find(({ mint }) => mint === STABLE)).toMatchObject({
      accounts: 2,
      amount: { raw: "1500000000", formatted: "1500" },
      value_usd: "1500.00",
    })
    expect(result.tokens.find(({ mint }) => mint === t22)).toMatchObject({
      decimals: 2,
      amount: { formatted: "123.45" },
    })
    expect(result.tokens.map(({ mint }) => mint)).not.toContain(EMPTIED)
    expect(result.zero_balances).toBe(1)
  })

  test("a token no source prices is unpriced and left out of the total, and listed after the priced ones by mint", async () => {
    const rig = setup()
    fundAndPrice(rig)
    const other = testAddress(53)
    for (const spam of [SPAM, other]) {
      rig.cluster.addMint(spam, { decimals: 9 })
      rig.cluster.addAssociatedTokenAccount(OWNER, spam, { amount: 10n ** 15n })
    }

    const result = await rig.read()

    expect(result.unpriced).toBe(2)
    expect(result.total_usd).toBe("1310.00")
    expect(result.tokens.map(({ mint }) => mint)).toEqual([STABLE, MEME, ...[SPAM, other].sort()])
    expect(result.tokens.slice(2).map(({ price, value_usd }) => [price, value_usd])).toEqual([
      [NOT_PRICED, null],
      [NOT_PRICED, null],
    ])
  })

  test("a failed price lookup is not_read for the holding and named, never unpriced, and the total sums what was priced", async () => {
    const rig = setup()
    fundAndPrice(rig)
    rig.coingecko.fail("token", 429)
    rig.jupiter.fail(500)

    const result = await rig.read()

    expect(result.tokens.map(({ price }) => price.status)).toEqual(["not_read", "not_read"])
    expect(result.unpriced).toBe(0)
    expect(result.total_usd).toBe("300.00")
    expect(result.not_read).toContainEqual(expect.stringMatching(/^prices of 2 tokens: .*rate_limited/))
  })

  test("a mint that cannot be read is listed without a label and named", async () => {
    const rig = setup()
    fundAndPrice(rig)
    const lost = testAddress(54)
    rig.cluster.addTokenAccount(testAddress(55), lost, OWNER, { amount: 7n })

    const result = await rig.read()

    expect(result.tokens.find(({ mint }) => mint === lost)).toMatchObject({
      label: { name: null, symbol: null, source: null },
      amount: { raw: "7" },
    })
    expect(result.not_read).toContainEqual(expect.stringContaining("1 mints could not be read"))
  })

  test("a devnet has no price, and no total", async () => {
    const rig = setup()
    fundAndPrice(rig)

    const result = await rig.read({ chain: "solana-devnet" })

    expect(result.native.price).toEqual({ status: "none", reason: "a testnet has no price" })
    expect(result.tokens.every(({ price }) => price.status === "none")).toBe(true)
    expect(result.total_usd).toBeNull()
    expect(rig.coingecko.requests).toHaveLength(0)
    expect(rig.jupiter.requests).toHaveLength(0)
  })

  test("an owner with nothing holds nothing, and a call without an owner is invalid_argument", async () => {
    const rig = setup()
    expect(await rig.read({ owner: testAddress(60) })).toMatchObject({
      native: { amount: { raw: "0" } },
      tokens: [],
      nfts: [],
      zero_balances: 0,
    })
    await expect(rig.read({ owner: undefined })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(rig.read({ owner: "nope" })).rejects.toMatchObject({ code: "invalid_argument" })
  })
})

describe("portfolio: one slot", () => {
  test("every request after the first carries the first answer's slot, and a later answer is said", async () => {
    const rig = setup()
    fundAndPrice(rig)
    let advanced = false
    rig.cluster.onRequest = ({ method }) => {
      if (method !== "getTokenAccountsByOwner" || advanced) return
      advanced = true
      rig.cluster.advance(1)
    }

    const result = await rig.read()

    expect(result.slot).toEqual({ slot: "2000", slots: { from: "2000", to: "2001" } })
    const configs = ["getBalance", "getTokenAccountsByOwner", "getMultipleAccounts"].flatMap((method) =>
      rig.cluster.requestsOf(method).map((params) => params.at(-1) as Record<string, unknown>),
    )
    expect(configs[0]?.minContextSlot).toBeUndefined()
    expect(configs.slice(1).every((config) => config.minContextSlot === 2000)).toBe(true)
    expect(rig.cluster.requestsOf("getTokenAccountsByOwner")).toHaveLength(2)
  })
})

describe("portfolio: caps", () => {
  /** Holds 1 of each of `count` tokens, in order, each with a name and priced at `usd(index)`; the first is number 1. */
  function hold(rig: ReturnType<typeof setup>, count: number, usd: (index: number) => number) {
    for (let index = 1; index <= count; index++) {
      const mint = testAddress(1000 + index)
      rig.cluster.addMint(mint, { decimals: 6 })
      rig.cluster.addMetadata({ mint, symbol: `T${index}`, tokenStandard: 2 })
      rig.cluster.addAssociatedTokenAccount(OWNER, mint, { amount: 1_000_000n })
      rig.coingecko.addToken("solana", mint, { usd: usd(index) })
    }
  }

  test("50 tokens are listed, largest value first, and the rest counted; the total holds all of them", async () => {
    const rig = setup()
    rig.cluster.setBalance(OWNER, SOL)
    hold(rig, 60, (index) => index)

    const result = await rig.read()

    expect(result.tokens).toHaveLength(50)
    expect(result.tokens[0]).toMatchObject({ mint: testAddress(1060), value_usd: "60.00" })
    expect(result.tokens[49]).toMatchObject({ mint: testAddress(1011), value_usd: "11.00" })
    expect(result.tokens_omitted).toBe(10)
    expect(result.total_usd).toBe("1830.00")
    expect(rig.cluster.requestsOf("getMultipleAccounts").map(([addresses]) => (addresses as string[]).length)).toEqual([
      100, 20,
    ])
  })

  test("the mints beyond the first 200 are not read: they are listed without a label, and counted", async () => {
    const rig = setup()
    hold(rig, MAX_MINTS_READ + 5, (index) => (index > MAX_MINTS_READ ? 1000 : 1))

    const result = await rig.read()

    expect(rig.cluster.requestsOf("getMultipleAccounts").map(([addresses]) => (addresses as string[]).length)).toEqual([
      100, 100, 100, 100,
    ])
    expect(result.not_read).toContainEqual(expect.stringContaining("5 holdings of mints beyond the first 200"))
    expect(result.tokens_omitted).toBe(MAX_MINTS_READ + 5 - 50)
    expect(result.tokens.slice(0, 5).map(({ label }) => label.source)).toEqual([null, null, null, null, null])
    expect(result.tokens[5]?.label).toMatchObject({ source: "metaplex", symbol: expect.stringMatching(/^T\d+$/) })
  })
})
