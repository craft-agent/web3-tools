import { describe, expect, test } from "bun:test"
import { RpcRefusal } from "../rpc/client"
import { rejection, toolError } from "../rpc/client.fixtures"
import { atBlock, blockArgSchema, noHistory, resolveBlock } from "./block"
import { nativeBalance, storageAt } from "./reads"
import { FakeEvmChain } from "./testing"
import { blockHashOf } from "./testing.shapes"

const ADDRESS = "0x1111111111111111111111111111111111111111"
const HEX_HASH = /^0x[0-9a-f]{64}$/
const SECONDS_PER_BLOCK = 12

const NO_HISTORY_MESSAGES = [
  "missing trie node 5e1c00 (path )",
  "header not found",
  "state histories haven't been fully indexed yet",
  "historical state 0x1234 is not available",
  "state is pruned for this block",
  "this request needs an archive node",
]

function refusalOf(message: string, code = -32000): RpcRefusal {
  return new RpcRefusal(`Base refused eth_call: ${message}`, { code, message })
}

describe("blockArgSchema", () => {
  test("takes a non-negative safe integer or one of the three tags, and nothing else", () => {
    for (const ok of [0, 1, 19_000_000, Number.MAX_SAFE_INTEGER, "latest", "safe", "finalized"]) {
      expect(blockArgSchema.safeParse(ok).success).toBe(true)
    }
    for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "pending", "earliest", "0x10", "", null]) {
      expect(blockArgSchema.safeParse(bad).success).toBe(false)
    }
  })
})

describe("resolveBlock", () => {
  test("a number resolves to its number, hex tag, hash and time", async () => {
    const chain = new FakeEvmChain("base")
    const block = await resolveBlock(chain.client(), 90)

    expect(block).toEqual({
      number: 90n,
      tag: "0x5a",
      hash: blockHashOf(90n).toLowerCase(),
      timestamp: 90 * SECONDS_PER_BLOCK,
    })
    expect(block.hash).toMatch(HEX_HASH)
  })

  test("latest, safe and finalized resolve to the head and the heads less their lags", async () => {
    const chain = new FakeEvmChain("base")
    chain.safeLag = 10
    chain.finalizedLag = 25
    const client = chain.client()

    expect((await resolveBlock(client, "latest")).number).toBe(100n)
    expect((await resolveBlock(client, "safe")).number).toBe(90n)
    expect((await resolveBlock(client, "finalized")).number).toBe(75n)
    expect(chain.requestsOf("eth_getBlockByNumber")).toEqual([
      ["latest", false],
      ["safe", false],
      ["finalized", false],
    ])
  })

  test("block 0 resolves", async () => {
    expect((await resolveBlock(new FakeEvmChain("base").client(), 0)).tag).toBe("0x0")
  })

  test("a number above the head is not_found, saying the block is not on the chain yet", async () => {
    const error = await toolError(resolveBlock(new FakeEvmChain("base").client(), 101))

    expect(error.code).toBe("not_found")
    expect(error.message).toBe("Block 101 is not on Base yet.")
  })

  test("a node that refuses a missing number is also not_found, and any other refusal passes", async () => {
    const chain = new FakeEvmChain("base")
    chain.inject("eth_getBlockByNumber", { error: { code: -32000, message: "Block not found" } })
    expect((await toolError(resolveBlock(chain.client(), 500))).code).toBe("not_found")

    chain.inject("eth_getBlockByNumber", { error: { code: -32603, message: "internal error" } })
    expect(await rejection(resolveBlock(chain.client(), 500))).toBeInstanceOf(RpcRefusal)
  })

  test("a tag the node refuses is invalid_argument naming the tag and quoting the refusal", async () => {
    const chain = new FakeEvmChain("base")
    chain.inject("eth_getBlockByNumber", { error: { code: -32602, message: "invalid block tag" } })
    const error = await toolError(resolveBlock(chain.client(), "safe"))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toBe('Base does not serve the "safe" block: invalid block tag')
  })

  test("a tag answered with no block is not_found", async () => {
    const chain = new FakeEvmChain("base")
    chain.inject("eth_getBlockByNumber", { result: null })

    expect((await toolError(resolveBlock(chain.client(), "finalized"))).message).toBe(
      "Base has no finalized block yet.",
    )
  })

  test("an answer that is not a block, or is another one, is upstream_error", async () => {
    const chain = new FakeEvmChain("base")
    const other = { number: "0x5", hash: blockHashOf(5n), timestamp: "0x1" }
    for (const result of ["nope", {}, { number: "0x5", hash: "0x12", timestamp: "0x1" }, other]) {
      chain.inject("eth_getBlockByNumber", { result })
      const error = await toolError(resolveBlock(chain.client(), 6))

      expect(error.code).toBe("upstream_error")
    }
  })
})

describe("noHistory", () => {
  test("a node's refusal of kept-away state is no_history, naming the chain, the block and the key", () => {
    for (const message of NO_HISTORY_MESSAGES) {
      const error = noHistory(refusalOf(message), "Base", 42n)

      expect(error?.code).toBe("upstream_error")
      expect(error?.message).toBe(
        "Base keeps no state for block 42; a recent block, or a provider with history (ALCHEMY_API_KEY), reads it.",
      )
      expect(error?.details).toEqual({ reason: "no_history", block: "42" })
    }
  })

  test("a block given as a hex quantity is shown in decimal, a tag as it is", () => {
    expect(noHistory(refusalOf("missing trie node"), "Base", "0x2a")?.details).toEqual({
      reason: "no_history",
      block: "42",
    })
    expect(noHistory(refusalOf("missing trie node"), "Base", "latest")?.details).toEqual({
      reason: "no_history",
      block: "latest",
    })
  })

  test("a revert, even one that mentions the words, and any other failure are not no_history", () => {
    expect(noHistory(refusalOf("execution reverted: archive", 3), "Base", 1n)).toBeUndefined()
    expect(noHistory(refusalOf("execution reverted: header not found"), "Base", 1n)).toBeUndefined()
    expect(noHistory(refusalOf("insufficient funds"), "Base", 1n)).toBeUndefined()
    expect(noHistory(new Error("missing trie node"), "Base", 1n)).toBeUndefined()
  })
})

describe("atBlock", () => {
  test("maps a state read at a block the node no longer keeps, and sends that block", async () => {
    const chain = new FakeEvmChain("base")
    chain.historyFrom = 60
    const client = chain.client()
    const old = await resolveBlock(client, 40)
    const error = await toolError(atBlock(client, old, () => nativeBalance(client, ADDRESS, old.tag)))

    expect(error.code).toBe("upstream_error")
    expect(error.details).toEqual({ reason: "no_history", block: "40" })
    expect(chain.stateBlocks()).toEqual(["0x28"])
  })

  test("a block the node keeps reads, at that block", async () => {
    const chain = new FakeEvmChain("base").setBalance(ADDRESS, 7n)
    chain.historyFrom = 60
    const client = chain.client()
    const recent = await resolveBlock(client, 80)

    expect(await atBlock(client, recent, () => nativeBalance(client, ADDRESS, recent.tag))).toBe(7n)
    expect(chain.stateBlocks()).toEqual(["0x50"])
  })

  test("a refusal that is not about history passes through unchanged", async () => {
    const chain = new FakeEvmChain("base")
    chain.inject("eth_getStorageAt", { error: { code: -32000, message: "execution reverted: archive" } })
    const client = chain.client()
    const pinned = await resolveBlock(client, 10)
    const error = await rejection(atBlock(client, pinned, () => storageAt(client, ADDRESS, 0n, pinned.tag)))

    expect(error).toBeInstanceOf(RpcRefusal)
  })
})
