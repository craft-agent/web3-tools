import { describe, expect, test } from "bun:test"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { HYPEREVM } from "../chains/hyperevm"
import { isToolError } from "../errors"
import { word } from "../evm/abi"
import { revertAnswer } from "../evm/testing.answers"
import { fakeRpc, type FakeRpcHandler } from "../rpc/testing"
import { OPENING_FEE_SELECTOR, readOpeningFee } from "./opening-fee"
import { FakeHyperEvm } from "./testing"

const SIGNATURE = "newCoreAccountFee()"

function rpcOf(handler: FakeRpcHandler, env: Record<string, string> = {}) {
  const { fetch, requests } = fakeRpc({ eth_call: handler })
  return { options: { fetch, env }, requests }
}

async function failureOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error("expected a failure")
}

describe("the opening fee's selector", () => {
  test("is the first four bytes of the signature's Keccak-256", () => {
    const hash = bytesToHex(keccak_256(new TextEncoder().encode(SIGNATURE)))
    expect(hash.slice(0, 8)).toBe(OPENING_FEE_SELECTOR)
    expect(OPENING_FEE_SELECTOR).toBe("820b3e1e")
  })
})

describe("readOpeningFee", () => {
  test("calls newCoreAccountFee() on the CoreDepositWallet of the network's HyperEVM", async () => {
    const { options, requests } = rpcOf({ result: `0x${word(100_000_000n)}` })

    expect(await readOpeningFee("testnet", options)).toBe(1_000_000n)

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe(HYPEREVM.testnet.rpc)
    expect(requests[0]?.params).toEqual([
      { to: HYPEREVM.testnet.coreDepositWallet, data: `0x${OPENING_FEE_SELECTOR}` },
      "latest",
    ])
    await readOpeningFee("mainnet", options)
    expect(requests[1]?.url).toBe(HYPEREVM.mainnet.rpc)
    expect((requests[1]?.params as [{ to: string }])[0].to).toBe(HYPEREVM.mainnet.coreDepositWallet)
  })

  test("gives the fee in USDC's smallest unit, from 8 decimals, rounded up", async () => {
    const cases: [bigint, bigint][] = [
      [0n, 0n],
      [1n, 1n],
      [99n, 1n],
      [100n, 1n],
      [101n, 2n],
      [150_000_000n, 1_500_000n],
      [150_000_001n, 1_500_001n],
    ]
    for (const [core, units] of cases) {
      expect(await readOpeningFee("testnet", rpcOf({ result: `0x${word(core)}` }).options), String(core)).toBe(units)
    }
  })

  test("the fake HyperEVM answers it beside the withdrawal fee, and a test sets it", async () => {
    const evm = new FakeHyperEvm()
    const options = { fetch: evm.route(() => Promise.reject(new Error("not reached"))), env: {} }
    expect(await readOpeningFee("testnet", options)).toBe(1_000_000n)
    evm.openingFee = 250_000_000n
    expect(await readOpeningFee("testnet", options)).toBe(2_500_000n)
    expect(evm.fee).toBe(100_000n)
  })

  test("a node's refusal is thrown as the client throws it, naming HyperEVM and no endpoint", async () => {
    const { options } = rpcOf({ error: { code: -32000, message: "node is down" } })
    const error = await failureOf(readOpeningFee("mainnet", options))
    expect(isToolError(error) && error.code).toBe("upstream_error")
    expect(error.message).toContain("HyperEVM")
    expect(error.message).not.toContain("rpc.hyperliquid")
  })

  test("a reverted call, an empty answer and one that is not a single word are upstream_error, never a fee of 0", async () => {
    const answers: FakeRpcHandler[] = [
      revertAnswer(""),
      { result: "0x" },
      { result: `0x${word(1n)}${word(2n)}` },
      { result: "0x12" },
      { result: "not hex" },
    ]
    for (const answer of answers) {
      const error = await failureOf(readOpeningFee("testnet", rpcOf(answer).options))
      expect(isToolError(error) && error.code).toBe("upstream_error")
      expect(error.message).toContain("HyperEVM Testnet")
    }
  })
})
