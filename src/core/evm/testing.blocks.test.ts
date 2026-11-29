import { describe, expect, test } from "bun:test"
import { FakeEvmChain } from "./testing"
import { blockHashOf } from "./testing.shapes"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

const GWEI = 10n ** 9n
const LOG = { address: HARDHAT_ADDRESS_1, topics: [`0x${"11".repeat(32)}`], data: "0x1234" }

describe("transactions added to the fake", () => {
  test("each lands in its block at the next position, with the receipt it was told", async () => {
    const fake = new FakeEvmChain("base")
    const first = fake.addTransaction({
      from: HARDHAT_ADDRESS_0,
      to: HARDHAT_ADDRESS_1,
      block: 95n,
      logs: [LOG],
      l1Fee: 7n,
    })
    const second = fake.addTransaction({ from: HARDHAT_ADDRESS_0, to: HARDHAT_ADDRESS_1, block: 95n, status: 0 })
    expect([first.index, second.index]).toEqual([0, 1])
    expect(first.tx.hash).not.toBe(second.tx.hash)
    const client = fake.client()
    expect(await client.call("eth_getTransactionReceipt", [second.tx.hash])).toMatchObject({
      status: "0x0",
      blockNumber: "0x5f",
      transactionIndex: "0x1",
      gasUsed: "0x5208",
    })
    expect(await client.call("eth_getTransactionReceipt", [first.tx.hash])).toMatchObject({
      l1Fee: "0x7",
      logs: [{ ...LOG, blockNumber: "0x5f", logIndex: "0x0", transactionHash: first.tx.hash, removed: false }],
    })
    expect(fake.nonceOf(HARDHAT_ADDRESS_0)).toBe(0n)
  })

  test("a transaction above the head is refused", () => {
    expect(() => new FakeEvmChain("base").addTransaction({ from: HARDHAT_ADDRESS_0, block: 101n })).toThrow(
      "above the head",
    )
  })

  test("a creation has no recipient, and a 7702 transaction lists its authorizations", async () => {
    const fake = new FakeEvmChain("base")
    const created = fake.addTransaction({ from: HARDHAT_ADDRESS_0, creates: HARDHAT_ADDRESS_1, data: "0x6080" })
    const delegated = fake.addTransaction({
      from: HARDHAT_ADDRESS_0,
      to: HARDHAT_ADDRESS_0,
      type: 4,
      authorizationList: [{ chainId: 1n, address: HARDHAT_ADDRESS_1, nonce: 2n, yParity: 1, r: 5n, s: 6n }],
    })
    const client = fake.client()
    expect(await client.call("eth_getTransactionByHash", [created.tx.hash])).toMatchObject({ to: null, type: "0x2" })
    expect(await client.call("eth_getTransactionReceipt", [created.tx.hash])).toMatchObject({
      to: null,
      contractAddress: HARDHAT_ADDRESS_1,
    })
    expect(await client.call("eth_getTransactionByHash", [delegated.tx.hash])).toMatchObject({
      type: "0x4",
      authorizationList: [
        { chainId: "0x1", address: HARDHAT_ADDRESS_1, nonce: "0x2", yParity: "0x1", r: "0x5", s: "0x6" },
      ],
    })
  })
})

describe("the blocks of the fake", () => {
  test("a full block holds its transactions as objects, a plain one their hashes, and both are found by hash", async () => {
    const fake = new FakeEvmChain("base")
    const { tx } = fake.addTransaction({ from: HARDHAT_ADDRESS_0, to: HARDHAT_ADDRESS_1, block: 90n, gasUsed: 50_000n })
    const client = fake.client()
    expect(await client.call("eth_getBlockByNumber", ["0x5a", false])).toMatchObject({
      transactions: [tx.hash],
      gasUsed: "0xc350",
    })
    const full = await client.call<{ transactions: unknown[] }>("eth_getBlockByNumber", ["0x5a", true])
    expect(full.transactions).toMatchObject([
      { hash: tx.hash, from: HARDHAT_ADDRESS_0, blockNumber: "0x5a", transactionIndex: "0x0" },
    ])
    expect(await client.call("eth_getBlockByHash", [blockHashOf(90n), true])).toEqual(full)
    expect(await client.call("eth_getBlockByHash", [`0x${"22".repeat(32)}`, true])).toBeNull()
    expect(await client.call("eth_getBlockByHash", [blockHashOf(500n), false])).toBeNull()
  })

  test("a test sets the fields of a block", async () => {
    const fake = new FakeEvmChain("base").setBlock(90, {
      miner: HARDHAT_ADDRESS_1,
      baseFee: null,
      gasLimit: 100n,
      gasUsed: 25n,
      withdrawals: 2,
      blobGasUsed: 3n,
      excessBlobGas: 4n,
    })
    const block = await fake.client().call<Record<string, unknown>>("eth_getBlockByNumber", ["0x5a", false])
    expect(block).toMatchObject({
      miner: HARDHAT_ADDRESS_1,
      gasLimit: "0x64",
      gasUsed: "0x19",
      blobGasUsed: "0x3",
      excessBlobGas: "0x4",
    })
    expect(block.withdrawals).toHaveLength(2)
    expect("baseFeePerGas" in block).toBe(false)
  })
})

describe("the fee history of the fake", () => {
  test("by default the base fee and a tip scaled by the percentile, for as many blocks as asked", async () => {
    const fake = new FakeEvmChain("base", { baseFee: 3n * GWEI, priorityFee: GWEI })
    const answer = await fake
      .client()
      .call<{ oldestBlock: string; baseFeePerGas: string[]; reward: string[][] }>("eth_feeHistory", [
        "0x14",
        "latest",
        [10, 50, 90],
      ])
    expect(answer.oldestBlock).toBe("0x51")
    expect(answer.baseFeePerGas).toHaveLength(21)
    expect(new Set(answer.baseFeePerGas)).toEqual(new Set(["0xb2d05e00"]))
    expect(answer.reward[0]).toEqual(["0xbebc200", "0x3b9aca00", "0x6b49d200"])
  })

  test("a test sets the history, or turns the method off", async () => {
    const fake = new FakeEvmChain("base", {
      feeHistory: { baseFees: [1n, 2n, 3n], rewards: [[4n], [5n]], gasUsedRatio: [0.1, 0.2] },
    })
    expect(await fake.client().call("eth_feeHistory", ["0x2", "latest", [50]])).toEqual({
      oldestBlock: "0x63",
      baseFeePerGas: ["0x1", "0x2", "0x3"],
      gasUsedRatio: [0.1, 0.2],
      reward: [["0x4"], ["0x5"]],
    })
    fake.feeHistory = "unsupported"
    await expect(fake.client().call("eth_feeHistory", ["0x2", "latest", []])).rejects.toMatchObject({
      code: "upstream_error",
    })
  })
})
