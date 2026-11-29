import { describe, expect, test } from "bun:test"
import { evmClient, type FetchLike } from "../rpc/client"
import { rejection, toolError } from "../rpc/client.fixtures"
import { word } from "./abi"
import { AGGREGATE3_SELECTOR, GET_ETH_BALANCE_SELECTOR, nativeBalances, readMany } from "./multicall"
import { PINNED, REVERTING_CALL, balanceCall, balanceResult, chainWithTokens, owner } from "./multicall.fixtures"
import { selectorOf } from "./testing.contracts"

const MANY = 250
const DELAY_MS = 5

describe("readMany through Multicall3", () => {
  test("answers a mix of successes and reverts in input order, in one request at the pinned block", async () => {
    const chain = chainWithTokens("base", 3)
    const plain = "0x3333333333333333333333333333333333333333"
    chain.addContract(plain)
    const calls = [balanceCall(2), REVERTING_CALL, { to: plain, data: "0x0102030405" }, balanceCall(0), balanceCall(1)]
    const results = await readMany(chain.client(), chain.chain, calls, PINNED)

    expect(results).toEqual([
      balanceResult(2),
      { ok: false },
      { ok: true, data: "0x" },
      balanceResult(0),
      balanceResult(1),
    ])
    const requests = chain.requestsOf("eth_call")
    expect(requests).toHaveLength(1)
    expect((requests[0]?.[0] as { to: string }).to).toBe(chain.chain.multicall as string)
    expect(chain.stateBlocks()).toEqual([PINNED])
  })

  test("calls to an address without code answer ok with no data, as eth_call does", async () => {
    const chain = chainWithTokens()
    const results = await readMany(chain.client(), chain.chain, [{ to: owner(9), data: "0x70a08231" }], PINNED)

    expect(results).toEqual([{ ok: true, data: "0x" }])
  })

  test("no calls is no request", async () => {
    const chain = chainWithTokens()

    expect(await readMany(chain.client(), chain.chain, [], PINNED)).toEqual([])
    expect(chain.requests).toHaveLength(0)
  })

  test("250 calls go in 3 requests of at most 100, results in input order", async () => {
    const chain = chainWithTokens("base", MANY)
    const calls = Array.from({ length: MANY }, (_, index) => balanceCall(index))
    const results = await readMany(chain.client(), chain.chain, calls, PINNED)

    expect(chain.requestsOf("eth_call")).toHaveLength(3)
    expect(results).toEqual(calls.map((_, index) => balanceResult(index)))
    expect(chain.stateBlocks()).toEqual(["0x5a", "0x5a", "0x5a"])
  })

  test("chunk sets the size of a request and concurrency bounds the requests in flight", async () => {
    const chain = chainWithTokens("base", MANY)
    let inFlight = 0
    let peak = 0
    const slow: FetchLike = async (url, init) => {
      peak = Math.max(peak, ++inFlight)
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS))
      try {
        return await chain.fetch(url, init)
      } finally {
        inFlight--
      }
    }
    const client = evmClient(chain.chain, { fetch: slow, env: {} })
    const calls = Array.from({ length: MANY }, (_, index) => balanceCall(index))
    const results = await readMany(client, chain.chain, calls, PINNED, { chunk: 10, concurrency: 3 })

    expect(chain.requestsOf("eth_call")).toHaveLength(25)
    expect(peak).toBe(3)
    expect(results).toEqual(calls.map((_, index) => balanceResult(index)))
  })

  test("a chunk or a concurrency that is not a whole number of at least 1 is a bug, not a request", async () => {
    const chain = chainWithTokens()
    for (const options of [{ chunk: 0 }, { chunk: 1.5 }, { concurrency: 0 }, { concurrency: Number.NaN }]) {
      const error = await toolError(readMany(chain.client(), chain.chain, [balanceCall(0)], PINNED, options))

      expect(error.code).toBe("internal_error")
    }
    expect(chain.requests).toHaveLength(0)
  })

  test("a chain with its own Multicall3 address is asked there", async () => {
    const chain = chainWithTokens("zksync")
    await readMany(chain.client(), chain.chain, [balanceCall(0)], PINNED)

    const [call] = chain.requestsOf("eth_call")
    expect((call?.[0] as { to: string }).to).toBe("0xF9cda624FBC7e059355ce98a31693d299FACd963")
  })

  test("the selectors are the ones of Multicall3", () => {
    expect(AGGREGATE3_SELECTOR).toBe(selectorOf("aggregate3((address,bool,bytes)[])"))
    expect(GET_ETH_BALANCE_SELECTOR).toBe(selectorOf("getEthBalance(address)"))
  })
})

describe("readMany replies that are not aggregate3's", () => {
  test("a reply of the wrong shape, or for another number of calls, is upstream_error", async () => {
    const replies = ["0x1234", `0x${word(32n)}${word(5n)}`, `0x${word(64n)}`, "0xzz", null, 7]
    for (const result of replies) {
      const chain = chainWithTokens()
      chain.inject("eth_call", { result })
      const error = await toolError(readMany(chain.client(), chain.chain, [balanceCall(0), balanceCall(1)], PINNED))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Base answered Multicall3 with something that is not the reply of aggregate3.")
    }
  })

  test("a reply whose data runs past its end is upstream_error", async () => {
    const chain = chainWithTokens()
    const tuple = `${word(1n)}${word(64n)}${word(500n)}`
    chain.inject("eth_call", { result: `0x${word(32n)}${word(1n)}${word(32n)}${tuple}` })

    const error = await toolError(readMany(chain.client(), chain.chain, [balanceCall(0)], PINNED))

    expect(error.code).toBe("upstream_error")
  })

  test("a failure of the request other than a revert propagates", async () => {
    const chain = chainWithTokens()
    chain.inject("eth_call", { error: { code: -32000, message: "out of gas" } })
    const error = await rejection(readMany(chain.client(), chain.chain, [balanceCall(0)], PINNED))

    expect((error as Error).message).toContain("out of gas")
    expect(chain.requestsOf("eth_call")).toHaveLength(1)
  })
})

describe("nativeBalances", () => {
  test("reads each balance in input order with getEthBalance in one request at the pinned block", async () => {
    const chain = chainWithTokens()
      .setBalance(owner(0), 5n)
      .setBalance(owner(1), 10n ** 20n)
    const balances = await nativeBalances(chain.client(), chain.chain, [owner(1), owner(2), owner(0)], PINNED)

    expect(balances).toEqual([10n ** 20n, 0n, 5n])
    expect(chain.requestsOf("eth_call")).toHaveLength(1)
    expect(chain.requestsOf("eth_getBalance")).toHaveLength(0)
    expect(chain.stateBlocks()).toEqual([PINNED])
  })

  test("batches like readMany, and no addresses is no request", async () => {
    const chain = chainWithTokens("base", MANY)
    const addresses = Array.from({ length: MANY }, (_, index) => owner(index))
    addresses.forEach((address, index) => chain.setBalance(address, BigInt(index) * 3n))

    const balances = await nativeBalances(chain.client(), chain.chain, addresses, PINNED)

    expect(balances).toEqual(addresses.map((_, index) => BigInt(index) * 3n))
    expect(chain.requestsOf("eth_call")).toHaveLength(3)
    expect(await nativeBalances(chain.client(), chain.chain, [], PINNED)).toEqual([])
  })

  test("a balance Multicall3 does not answer as a word fails the call", async () => {
    const chain = chainWithTokens()
    const tuple = `${word(1n)}${word(64n)}${word(1n)}${"ab".padEnd(64, "0")}`
    chain.inject("eth_call", { result: `0x${word(32n)}${word(1n)}${word(32n)}${tuple}` })
    const error = await toolError(nativeBalances(chain.client(), chain.chain, [owner(0)], PINNED))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(`Base did not answer the balance of ${owner(0)}; try again.`)
  })
})
