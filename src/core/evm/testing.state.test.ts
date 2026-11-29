import { describe, expect, test } from "bun:test"
import { RpcRefusal } from "../rpc/client"
import { rejection } from "../rpc/client.fixtures"
import { word } from "./abi"
import { codeAt, hasCode, nativeBalance, storageAt, tokenFacts, transactionCount } from "./reads"
import { FakeEvmChain } from "./testing"
import { newErc20 } from "./testing.contracts"
import { stateBlocksOf } from "./testing.state"

const ADDRESS = "0x1111111111111111111111111111111111111111"
const TOKEN = "0x2222222222222222222222222222222222222222"
const SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"

async function refusalOf(promise: Promise<unknown>): Promise<RpcRefusal> {
  const error = await rejection(promise)
  expect(error).toBeInstanceOf(RpcRefusal)
  return error as RpcRefusal
}

describe("the fake chain's block arguments", () => {
  test("a state read above the head fails as a node does, whichever method", async () => {
    const chain = new FakeEvmChain("base")
    const client = chain.client()
    const reads = [
      nativeBalance(client, ADDRESS, "0x65"),
      transactionCount(client, ADDRESS, "0x65"),
      codeAt(client, ADDRESS, "0x65"),
      storageAt(client, ADDRESS, 0n, "0x65"),
      tokenFacts(client, TOKEN, "0x65"),
    ]
    for (const read of reads) {
      const refusal = await refusalOf(read)
      expect(refusal.rpc).toEqual({ code: -32000, message: "header not found" })
    }
  })

  test("historyFrom makes a state read at an older block fail with a missing trie node, and only that", async () => {
    const chain = new FakeEvmChain("base").setBalance(ADDRESS, 3n)
    chain.historyFrom = 50
    const client = chain.client()

    const refusal = await refusalOf(nativeBalance(client, ADDRESS, "0x31"))
    expect(refusal.rpc.code).toBe(-32000)
    expect(refusal.rpc.message).toContain("missing trie node")
    expect(await nativeBalance(client, ADDRESS, "0x32")).toBe(3n)
    expect(await nativeBalance(client, ADDRESS)).toBe(3n)
    chain.historyFrom = undefined
    expect(await nativeBalance(client, ADDRESS, "0x31")).toBe(3n)
  })

  test("safe and finalized are the head less their lags, which a test may set", async () => {
    const chain = new FakeEvmChain("base")
    const client = chain.client()
    const number = async (tag: string) => {
      const block = await client.call<{ number: string }>("eth_getBlockByNumber", [tag, false])
      return Number(block.number)
    }

    expect([await number("latest"), await number("safe"), await number("finalized")]).toEqual([100, 68, 36])
    chain.safeLag = 1
    chain.finalizedLag = 500
    expect([await number("safe"), await number("finalized"), await number("earliest")]).toEqual([99, 0, 0])
  })

  test("stateBlocks lists the block argument of every state request and no other", async () => {
    const chain = new FakeEvmChain("base").addContract(TOKEN, newErc20())
    const client = chain.client()
    await client.call("eth_blockNumber")
    await nativeBalance(client, ADDRESS, "0x10")
    await transactionCount(client, ADDRESS, "pending")
    await hasCode(client, TOKEN)
    await storageAt(client, TOKEN, 1n, "0x11")
    await tokenFacts(client, TOKEN, "0x12")

    expect(chain.stateBlocks()).toEqual(["0x10", "pending", "latest", "0x11", "0x12", "0x12", "0x12"])
    expect(stateBlocksOf([])).toEqual([])
  })
})

describe("the fake chain's storage and code", () => {
  test("setStorage answers eth_getStorageAt, and an unset slot reads as zero", async () => {
    const chain = new FakeEvmChain("base")
      .setStorage(ADDRESS, SLOT, 0xabcdn)
      .setStorage(ADDRESS, 0n, `0x${"ff".repeat(32)}`)
    const client = chain.client()

    expect(await storageAt(client, ADDRESS, SLOT)).toBe(`0x${word(0xabcdn)}`)
    expect(await storageAt(client, ADDRESS, BigInt(SLOT))).toBe(`0x${word(0xabcdn)}`)
    expect(await storageAt(client, ADDRESS, 0n)).toBe(`0x${"ff".repeat(32)}`)
    expect(await storageAt(client, ADDRESS, 1n)).toBe(`0x${word(0n)}`)
    expect(await storageAt(client, TOKEN, SLOT)).toBe(`0x${word(0n)}`)
  })

  test("codeAt and hasCode read the code of a contract and of an address without any", async () => {
    const chain = new FakeEvmChain("base").addContract(TOKEN, newErc20())
    const client = chain.client()

    expect(await codeAt(client, TOKEN)).toBe("0x6080604052")
    expect(await codeAt(client, ADDRESS)).toBe("0x")
    expect(await hasCode(client, TOKEN)).toBe(true)
    expect(await hasCode(client, ADDRESS)).toBe(false)
  })

  test("Multicall3 has code unless it is dropped, and a chain without it has none", async () => {
    const chain = new FakeEvmChain("base")
    const client = chain.client()
    const multicall = chain.chain.multicall as string

    expect(await hasCode(client, multicall)).toBe(true)
    chain.hasMulticall = false
    expect(await hasCode(client, multicall)).toBe(false)
    expect(await hasCode(new FakeEvmChain("unichain-sepolia").client(), multicall)).toBe(false)
  })

  test("a storage word a node answers short is read with its leading zeros, and one that is no word is refused", async () => {
    const chain = new FakeEvmChain("base")
    const client = chain.client()

    chain.inject("eth_getStorageAt", { result: "0x5" })
    expect(await rejection(storageAt(client, ADDRESS, 0n))).toBeInstanceOf(Error)
    chain.inject("eth_getStorageAt", { result: "0x05" })
    expect(await storageAt(client, ADDRESS, 0n)).toBe(`0x${word(5n)}`)
    chain.inject("eth_getStorageAt", { result: `0x${"00".repeat(33)}` })
    expect(await rejection(storageAt(client, ADDRESS, 0n))).toBeInstanceOf(Error)
  })
})
