import { describe, expect, test } from "bun:test"
import { evmChain } from "../chains/evm"
import { rejection, toolError } from "../rpc/client.fixtures"
import { nativeBalances, readMany } from "./multicall"
import { PINNED, REVERTING_CALL, balanceCall, balanceResult, chainWithTokens, owner } from "./multicall.fixtures"

const MANY = 250

function expectAllAtPinned(blocks: unknown[]): void {
  expect(blocks.length).toBeGreaterThan(0)
  for (const block of blocks) expect(block).toBe(PINNED)
}

describe("readMany on a chain without Multicall3", () => {
  test("reads each call as a single eth_call at the same block, in input order", async () => {
    const chain = chainWithTokens("unichain-sepolia")
    const calls = [balanceCall(1), REVERTING_CALL, balanceCall(0)]
    const results = await readMany(chain.client(), chain.chain, calls, PINNED)

    expect(evmChain("unichain-sepolia").multicall).toBeUndefined()
    expect(results).toEqual([balanceResult(1), { ok: false }, balanceResult(0)])
    expect(chain.requestsOf("eth_call")).toHaveLength(3)
    expect(chain.stateBlocks()).toEqual([PINNED, PINNED, PINNED])
  })

  test("more calls than the concurrency still read every one once, at the pinned block", async () => {
    const chain = chainWithTokens("unichain-sepolia", MANY)
    const calls = Array.from({ length: MANY }, (_, index) => balanceCall(index))
    const results = await readMany(chain.client(), chain.chain, calls, PINNED, { concurrency: 2 })

    expect(results).toEqual(calls.map((_, index) => balanceResult(index)))
    expect(chain.requestsOf("eth_call")).toHaveLength(MANY)
    expectAllAtPinned(chain.stateBlocks())
  })

  test("a failure of a single call fails the read once and starts no more", async () => {
    const chain = chainWithTokens("unichain-sepolia", 10)
    chain.inject("eth_call", { error: { code: -32000, message: "boom" } })
    const calls = Array.from({ length: 10 }, (_, index) => balanceCall(index))
    const error = await rejection(readMany(chain.client(), chain.chain, calls, PINNED, { concurrency: 1 }))

    expect((error as Error).message).toContain("boom")
    expect(chain.requestsOf("eth_call")).toHaveLength(1)
  })

  test("native balances are single eth_getBalance reads at the same block", async () => {
    const chain = chainWithTokens("unichain-sepolia").setBalance(owner(0), 5n)
    const balances = await nativeBalances(chain.client(), chain.chain, [owner(0), owner(1)], PINNED)

    expect(balances).toEqual([5n, 0n])
    expect(chain.requestsOf("eth_getBalance")).toHaveLength(2)
    expect(chain.requestsOf("eth_call")).toHaveLength(0)
    expect(chain.stateBlocks()).toEqual([PINNED, PINNED])
  })
})

describe("readMany when Multicall3 cannot answer", () => {
  test("an aggregate that returns 0x (no code at the block) falls back to single calls at the same block", async () => {
    const chain = chainWithTokens()
    chain.hasMulticall = false
    const results = await readMany(chain.client(), chain.chain, [balanceCall(0), balanceCall(2)], PINNED)

    expect(results).toEqual([balanceResult(0), balanceResult(2)])
    expect(chain.requestsOf("eth_call")).toHaveLength(3)
    expect(chain.stateBlocks()).toEqual([PINNED, PINNED, PINNED])
  })

  test("an aggregate that reverts falls back to single calls", async () => {
    const chain = chainWithTokens()
    chain.inject("eth_call", { error: { code: 3, message: "execution reverted", data: "0x" } })
    const results = await readMany(chain.client(), chain.chain, [balanceCall(1), REVERTING_CALL], PINNED)

    expect(results).toEqual([balanceResult(1), { ok: false }])
    expect(chain.requestsOf("eth_call")).toHaveLength(3)
    expectAllAtPinned(chain.stateBlocks())
  })

  test("only the chunk that cannot be answered falls back", async () => {
    const chain = chainWithTokens("base", 5)
    chain.inject("eth_call", { error: { code: 3, message: "execution reverted" } })
    const calls = Array.from({ length: 5 }, (_, index) => balanceCall(index))
    const results = await readMany(chain.client(), chain.chain, calls, PINNED, { chunk: 2, concurrency: 1 })

    expect(results).toEqual(calls.map((_, index) => balanceResult(index)))
    expect(chain.requestsOf("eth_call")).toHaveLength(3 + 2)
    expectAllAtPinned(chain.stateBlocks())
  })

  test("native balances fall back to eth_getBalance when Multicall3 has no code", async () => {
    const chain = chainWithTokens().setBalance(owner(2), 9n)
    chain.hasMulticall = false
    const balances = await nativeBalances(chain.client(), chain.chain, [owner(2), owner(0)], PINNED)

    expect(balances).toEqual([9n, 0n])
    expect(chain.requestsOf("eth_getBalance")).toHaveLength(2)
    expectAllAtPinned(chain.stateBlocks())
  })
})

describe("readMany on a node without history", () => {
  test("through Multicall3 it is no_history, naming the block", async () => {
    const chain = chainWithTokens()
    chain.historyFrom = 95
    const error = await toolError(readMany(chain.client(), chain.chain, [balanceCall(0)], PINNED))

    expect(error.code).toBe("upstream_error")
    expect(error.details).toEqual({ reason: "no_history", block: "90" })
    expect(error.message).toBe(
      "Base keeps no state for block 90; a recent block, or a provider with history (ALCHEMY_API_KEY), reads it.",
    )
  })

  test("through single calls, and for balances, it is the same", async () => {
    const chain = chainWithTokens("unichain-sepolia")
    chain.historyFrom = 95

    const calls = await toolError(readMany(chain.client(), chain.chain, [balanceCall(0)], PINNED))
    const balances = await toolError(nativeBalances(chain.client(), chain.chain, [owner(0)], PINNED))

    for (const error of [calls, balances]) {
      expect(error.details).toEqual({ reason: "no_history", block: "90" })
    }
  })

  test("a block the node keeps reads", async () => {
    const chain = chainWithTokens()
    chain.historyFrom = 95
    const results = await readMany(chain.client(), chain.chain, [balanceCall(0)], "0x63")

    expect(results).toEqual([balanceResult(0)])
  })
})
