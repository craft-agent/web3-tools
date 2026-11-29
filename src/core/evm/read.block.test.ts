import { describe, expect, test } from "bun:test"
import { parseEvmAddress } from "./address"
import { setupRead } from "./read.fixtures"
import { blockHashOf } from "./testing.shapes"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

const GWEI = 10n ** 9n

/** The address whose last digits are `n`, in checksum case. */
const address = (n: number) => parseEvmAddress(`0x${n.toString(16).padStart(40, "0")}`)

function setup(chain = "ethereum") {
  const { fake, call } = setupRead(chain)
  const send = (to: string | null, options: Record<string, unknown> = {}) =>
    fake.addTransaction({ from: HARDHAT_ADDRESS_0, to, block: 90n, ...options })
  return {
    fake,
    send,
    read: async (args: Record<string, unknown> = {}) => (await call({ method: "block", ...args })).block!,
  }
}

describe("block", () => {
  test("by number: the header's figures, in one request and with no receipt read", async () => {
    const { fake, send, read } = setup()
    send(HARDHAT_ADDRESS_1, { gasUsed: 15_000_000n })
    fake.setBlock(90, { miner: HARDHAT_ADDRESS_1, baseFee: 2n * GWEI, gasLimit: 30_000_000n, gasUsed: 15_000_000n })
    fake.requests.length = 0

    const block = await read({ block: 90 })

    expect(block).toEqual({
      chain: "ethereum",
      number: "90",
      hash: blockHashOf(90n),
      parent_hash: blockHashOf(89n),
      time: "1970-01-01T00:18:00Z",
      timestamp: 1080,
      fee_recipient: HARDHAT_ADDRESS_1,
      gas_used: "15000000",
      gas_limit: "30000000",
      gas_used_pct: 50,
      base_fee: { wei: "2000000000", gwei: "2" },
      burned: "0.03 ETH",
      blob_gas_used: null,
      excess_blob_gas: null,
      withdrawals: null,
      transactions: 1,
      by_type: { legacy: 0, access_list: 0, eip1559: 1, blob: 0, set_code: 0, other: 0 },
      contract_creations: 0,
      most_called: [{ address: HARDHAT_ADDRESS_1, calls: 1 }],
      explorer: "https://etherscan.io/block/90",
      not_read: ["priority_fees", "failed_transactions"],
    })
    expect(fake.requests.map((request) => request.method)).toEqual(["eth_getBlockByNumber"])
    expect(fake.requests[0]?.params).toEqual(["0x5a", true])
  })

  test("by tag, and the latest when none is given", async () => {
    const { fake, read } = setup()
    fake.safeLag = 10
    expect((await read()).number).toBe("100")
    expect((await read({ block: "safe" })).number).toBe("90")
    expect(fake.requestsOf("eth_getBlockByNumber")).toEqual([
      ["latest", true],
      ["safe", true],
    ])
  })

  test("by hash: one request by hash", async () => {
    const { fake, read } = setup()
    const block = await read({ block: blockHashOf(80n).toUpperCase().replace("0X", "0x") })
    expect(block).toMatchObject({ number: "80", hash: blockHashOf(80n) })
    expect(fake.requests.map((request) => request.method)).toEqual(["eth_getBlockByHash"])
    expect(fake.requests[0]?.params).toEqual([blockHashOf(80n), true])
  })

  test("transactions by type, contract creations and the addresses most are sent to, ties by address", async () => {
    const { send, read } = setup()
    const [a, b, c, d, e, f] = [1, 2, 3, 4, 5, 6].map(address)
    for (const to of [c, b, b, a, a, c, d, e, f]) send(to)
    send(a, { type: 0 })
    send(null, { type: 1, creates: address(99) })
    send(b, { type: 3 })
    send(b, { type: 4 })
    send(b, { type: 0x7e })

    const block = await read({ block: 90 })

    expect(block.transactions).toBe(14)
    expect(block.by_type).toEqual({ legacy: 1, access_list: 1, eip1559: 9, blob: 1, set_code: 1, other: 1 })
    expect(block.contract_creations).toBe(1)
    expect(block.most_called).toEqual([
      { address: b, calls: 5 },
      { address: a, calls: 3 },
      { address: c, calls: 2 },
      { address: d, calls: 1 },
      { address: e, calls: 1 },
    ])
  })

  test("the burn is the base fee times the gas used, and a block without a base fee burns nothing it names", async () => {
    const { fake, read } = setup()
    fake.setBlock(90, { baseFee: 3n * GWEI, gasUsed: 21_000n })
    fake.setBlock(91, { baseFee: null, gasUsed: 21_000n })
    expect(await read({ block: 90 })).toMatchObject({ base_fee: { gwei: "3" }, burned: "0.000063 ETH" })
    expect(await read({ block: 91 })).toMatchObject({ base_fee: null, burned: null })
  })

  test("the gas used as a percentage to one decimal, withdrawals and blobs where the block has them", async () => {
    const { fake, read } = setup("base")
    fake.setBlock(90, { gasLimit: 3n, gasUsed: 1n, withdrawals: 16, blobGasUsed: 131072n, excessBlobGas: 5n })
    expect(await read({ block: 90 })).toMatchObject({
      gas_used_pct: 33.3,
      withdrawals: 16,
      blob_gas_used: "131072",
      excess_blob_gas: "5",
    })
    fake.setBlock(91, { gasLimit: 0n })
    expect(await read({ block: 91 })).toMatchObject({ gas_used_pct: null })
  })

  test("a block the chain has not reached, or has no hash for, is not_found", async () => {
    const { read } = setup()
    await expect(read({ block: 101 })).rejects.toMatchObject({ code: "not_found" })
    await expect(read({ block: `0x${"ab".repeat(32)}` })).rejects.toMatchObject({ code: "not_found" })
  })

  test("a node that answers something that is not a block is upstream_error", async () => {
    const { fake, read } = setup()
    const held = await fake.client().call<object>("eth_getBlockByNumber", ["0x5a", false])
    for (const result of [
      { hash: "nope" },
      { ...held, number: "0x5b" },
      { ...held, transactions: [`0x${"ab".repeat(32)}`] },
    ]) {
      fake.inject("eth_getBlockByNumber", { result })
      await expect(read({ block: 90 })).rejects.toMatchObject({ code: "upstream_error" })
    }
  })
})
