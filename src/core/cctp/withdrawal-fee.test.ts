import { describe, expect, test } from "bun:test"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { HYPEREVM } from "../chains/hyperevm"
import { isToolError } from "../errors"
import { word } from "../evm/abi"
import { revertAnswer } from "../evm/testing.answers"
import { fakeRpc, type FakeRpcHandler } from "../rpc/testing"
import { readWithdrawalFee, WITHDRAWAL_FEE_SELECTOR } from "./withdrawal-fee"

const SIGNATURE = "calculateCrossChainWithdrawalFee(bool,uint32)"

/** A client's options over a fake endpoint that answers `eth_call` as `handler` says. */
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

describe("the withdrawal fee's selector", () => {
  test("is the first four bytes of the signature's Keccak-256", () => {
    const hash = bytesToHex(keccak_256(new TextEncoder().encode(SIGNATURE)))
    expect(hash.slice(0, 8)).toBe(WITHDRAWAL_FEE_SELECTOR)
    expect(WITHDRAWAL_FEE_SELECTOR).toBe("e26f7d23")
  })
})

describe("readWithdrawalFee", () => {
  test("calls the CoreDepositWallet of the network's HyperEVM with shouldForward true and the destination domain", async () => {
    const { options, requests } = rpcOf({ result: `0x${word(150_000n)}` })

    expect(await readWithdrawalFee("testnet", 6, options)).toBe(150_000n)

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe(HYPEREVM.testnet.rpc)
    expect(requests[0]?.params).toEqual([
      { to: HYPEREVM.testnet.coreDepositWallet, data: `0x${WITHDRAWAL_FEE_SELECTOR}${word(1n)}${word(6n)}` },
      "latest",
    ])
  })

  test("mainnet asks mainnet's HyperEVM, and a fee of 0 is read as 0", async () => {
    const { options, requests } = rpcOf({ result: `0x${word(0n)}` })
    expect(await readWithdrawalFee("mainnet", 0, options)).toBe(0n)
    expect(requests[0]?.url).toBe(HYPEREVM.mainnet.rpc)
    expect((requests[0]?.params as [{ to: string }])[0].to).toBe(HYPEREVM.mainnet.coreDepositWallet)
  })

  test("goes through Alchemy when its key is set, and the key is nowhere in what it throws", async () => {
    const key = "alchemy-secret-key"
    const { options, requests } = rpcOf(
      { error: { code: -32000, message: `bad request for ${key}` } },
      { ALCHEMY_API_KEY: key },
    )

    const error = await failureOf(readWithdrawalFee("testnet", 3, options))

    expect(requests[0]?.url).toBe("https://hyperliquid-testnet.g.alchemy.com/v2")
    expect(error.message).toContain("HyperEVM Testnet")
    expect(error.message).not.toContain(key)
    expect(error.message).not.toContain("http")
  })

  test("a node's refusal is thrown as the client throws it, naming HyperEVM and no endpoint", async () => {
    const { options } = rpcOf({ error: { code: -32000, message: "node is down" } })
    const error = await failureOf(readWithdrawalFee("mainnet", 3, options))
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
      const { options } = rpcOf(answer)
      const error = await failureOf(readWithdrawalFee("testnet", 3, options))
      expect(isToolError(error) && error.code).toBe("upstream_error")
      expect(error.message).toContain("HyperEVM Testnet")
    }
  })
})
