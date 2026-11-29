import { describe, expect, test } from "bun:test"
import { evmChain } from "../chains/evm"
import { priceDataFees } from "./fees"
import { FakeEvmChain } from "./testing"
import { HARDHAT_ADDRESS_1 } from "./testing.sign"
import type { EvmTransactionRequest } from "./transaction"

const REQUEST: EvmTransactionRequest = {
  chainId: 8453,
  to: HARDHAT_ADDRESS_1,
  value: 1n,
  data: "0x",
  nonce: 1n,
  gasLimit: 21_000n,
  maxFeePerGas: 10n ** 9n,
  maxPriorityFeePerGas: 1n,
}

describe("priceDataFees", () => {
  test("the oracle's L1 and operator fees, unscaled by default, read at the latest block", async () => {
    const fake = new FakeEvmChain("base")
    fake.oracle = { l1Fee: 100n, operatorFee: 7n, tokenRatio: 1n }
    expect(await priceDataFees(fake.client(), evmChain("base"), REQUEST)).toEqual({ l1Fee: 100n, operatorFee: 7n })
    expect(fake.requestsOf("eth_call").map(([, block]) => block)).toEqual(["latest", "latest"])
  })

  test("the margin multiplies the L1 fee alone, and the block is the one asked", async () => {
    const fake = new FakeEvmChain("base")
    fake.oracle = { l1Fee: 100n, operatorFee: 7n, tokenRatio: 1n }
    const fees = await priceDataFees(fake.client(), evmChain("base"), REQUEST, { margin: 2n, block: "0x5a" })
    expect(fees).toEqual({ l1Fee: 200n, operatorFee: 7n })
    expect(new Set(fake.requestsOf("eth_call").map(([, block]) => block))).toEqual(new Set(["0x5a"]))
  })

  test("a chain with no fee beyond gas, or Linea, makes no request", async () => {
    const fake = new FakeEvmChain("ethereum")
    for (const key of ["ethereum", "linea"]) {
      expect(await priceDataFees(fake.client(), evmChain(key), REQUEST)).toEqual({ l1Fee: 0n, operatorFee: 0n })
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("an oracle that cannot be read is upstream_error", async () => {
    const fake = new FakeEvmChain("base")
    fake.oracle = { l1Fee: "revert", operatorFee: 0n, tokenRatio: 1n }
    await expect(priceDataFees(fake.client(), evmChain("base"), REQUEST)).rejects.toMatchObject({
      code: "upstream_error",
    })
  })
})
