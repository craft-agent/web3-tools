import { beforeEach, describe, expect, test } from "bun:test"
import { evmChain } from "../chains/evm"
import { resetPriceCache } from "../prices/cache"
import { FakeCoinGecko } from "../prices/testing"
import { COINGECKO_KEY_VARIABLE } from "../rpc/providers"
import type { Holding } from "./read.portfolio.holdings"
import { pricingOrder } from "./read.portfolio.order"

beforeEach(resetPriceCache)

const address = (digit: string) => `0x${digit.repeat(40)}`
const holding = (digit: string, raw: bigint, decimals: number | null): Holding => ({
  address: address(digit),
  raw,
  decimals,
  symbol: null,
})

function setup(listed: string[] = []) {
  const fake = new FakeCoinGecko()
  fake.setCoinList(
    listed.map((digit) => ({ id: digit, name: digit, symbol: digit, platforms: { ethereum: address(digit) } })),
  )
  return { fake, deps: { fetch: fake.fetch, env: {} } }
}

const digits = (ordered: Holding[]) => ordered.map((entry) => entry.address.slice(2, 3))

describe("pricingOrder", () => {
  const held = [
    holding("a", 10n ** 24n, 18), // 1 000 000, whatever its raw size
    holding("b", 5_000_000_000n, 6), // 5 000
    holding("c", 7n, null), // no decimals: last
    holding("d", 10n ** 12n, 6), // 1 000 000: ties with a
    holding("e", 3n, 0), // 3
  ]

  test("balances with their decimals applied, compared exactly, those without decimals last, a tie by address", async () => {
    const { deps } = setup()
    const { ordered, notRead } = await pricingOrder(evmChain("ethereum"), held, deps)
    expect(digits(ordered)).toEqual(["a", "d", "b", "e", "c"])
    expect(notRead).toEqual([])
  })

  test("the tokens CoinGecko lists on the chain's platform come first, each group in that order", async () => {
    const { fake, deps } = setup(["c", "e", "b"])
    const { ordered } = await pricingOrder(evmChain("ethereum"), held, deps)
    expect(digits(ordered)).toEqual(["b", "e", "c", "a", "d"])
    expect(fake.requestsTo("/coins/list")).toHaveLength(1)
  })

  test("another platform's listing does not count", async () => {
    const { deps } = setup(["c"])
    const { ordered } = await pricingOrder(evmChain("base"), held, deps)
    expect(digits(ordered)).toEqual(["a", "d", "b", "e", "c"])
  })

  test("with a key, a testnet, or nothing held, no list is asked for", async () => {
    const { fake, deps } = setup(["c"])
    const keyed = { ...deps, env: { [COINGECKO_KEY_VARIABLE]: "key-0123456789" } }
    expect(digits((await pricingOrder(evmChain("ethereum"), held, keyed)).ordered)).toEqual(["a", "d", "b", "e", "c"])
    await pricingOrder(evmChain("sepolia"), held, deps)
    await pricingOrder(evmChain("ethereum"), [], deps)
    expect(fake.requests).toHaveLength(0)
  })

  test("a coin list that failed leaves the balance order and names coin_list", async () => {
    const { fake, deps } = setup(["c"])
    fake.fail("list", 500)
    const { ordered, notRead } = await pricingOrder(evmChain("ethereum"), held, deps)
    expect(digits(ordered)).toEqual(["a", "d", "b", "e", "c"])
    expect(notRead).toEqual([expect.stringMatching(/^coin_list: upstream_error/)])
  })
})
