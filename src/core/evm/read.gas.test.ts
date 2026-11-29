import { describe, expect, test } from "bun:test"
import { setupRead } from "./read.fixtures"

const GWEI = 10n ** 9n

/** Two blocks: base fees 7, 8 and then 9 (the next block's); tips 1 to 3 gwei in one, 3 to 9 in the other. */
const HISTORY = {
  baseFees: [7n * GWEI, 8n * GWEI, 9n * GWEI],
  rewards: [
    [1n * GWEI, 2n * GWEI, 3n * GWEI],
    [3n * GWEI, 4n * GWEI, 9n * GWEI],
  ],
}

function setup(chain = "ethereum") {
  const { fake, call } = setupRead(chain)
  fake.feeHistory = HISTORY
  fake.gasPrice = 13n * GWEI
  return { fake, read: async () => (await call({ method: "gas" })).gas! }
}

describe("gas on a chain with no fee beyond gas", () => {
  test("the history's newest block, the next base fee, the median tips and what a transfer costs", async () => {
    const { fake, read } = setup()
    const gas = await read()
    expect(gas).toEqual({
      chain: "ethereum",
      block: "100",
      next_base_fee_gwei: "9",
      priority_fee_gwei: { low: "2", medium: "3", high: "6" },
      gas_price_gwei: "13",
      costs: {
        native_transfer: {
          basis: expect.stringContaining("21,000 gas"),
          gas: "21000",
          execution: "0.000252 ETH",
          l1_data: "0 ETH",
          operator: "0 ETH",
          total: "0.000252 ETH",
        },
        token_transfer: {
          basis: expect.stringContaining("typically"),
          gas: "65000",
          execution: "0.00078 ETH",
          l1_data: "0 ETH",
          operator: "0 ETH",
          total: "0.00078 ETH",
        },
      },
      not_read: [],
    })
    expect(fake.requestsOf("eth_feeHistory")).toEqual([["0x14", "latest", [10, 50, 90]]])
    expect(fake.requestsOf("eth_gasPrice")).toHaveLength(1)
    expect(fake.requests).toHaveLength(2)
  })

  test("the median of an even number of blocks is the whole-number mean of the two in the middle", async () => {
    const { fake, read } = setup()
    fake.feeHistory = {
      baseFees: [1n, 2n, 3n, 4n, 5n],
      rewards: [
        [1n, 1n, 10n],
        [2n, 2n, 20n],
        [3n, 3n, 30n],
        [4n, 4n, 40n],
      ],
    }
    expect((await read()).priority_fee_gwei).toEqual({ low: "0.000000002", medium: "0.000000002", high: "0.000000025" })
    expect((await read()).next_base_fee_gwei).toBe("0.000000005")
  })

  test("a node with no fee history gives its gas price alone, and the tips are not_read", async () => {
    const { fake, read } = setup()
    fake.feeHistory = "unsupported"
    const gas = await read()
    expect(gas).toMatchObject({
      block: null,
      next_base_fee_gwei: null,
      priority_fee_gwei: null,
      gas_price_gwei: "13",
      costs: { native_transfer: { execution: "0.000273 ETH", total: "0.000273 ETH" } },
      not_read: ["priority_fees"],
    })
  })

  test("a fee history that is no history is upstream_error", async () => {
    const { fake, read } = setup()
    fake.inject("eth_feeHistory", { result: { oldestBlock: "0x1", baseFeePerGas: [] } })
    await expect(read()).rejects.toMatchObject({ code: "upstream_error" })
  })
})

describe("gas on a chain with an L1 data fee", () => {
  test("OP Stack: the oracle's L1 data and operator fees, read at the history's newest block", async () => {
    const { fake, read } = setup("base")
    fake.oracle = { l1Fee: 10n ** 12n, operatorFee: 5n * 10n ** 11n, tokenRatio: 1n }
    const gas = await read()
    expect(gas.costs.native_transfer).toMatchObject({
      execution: "0.000252 ETH",
      l1_data: "0.000001 ETH",
      operator: "0.0000005 ETH",
      total: "0.0002535 ETH",
    })
    expect(gas.costs.token_transfer).toMatchObject({ execution: "0.00078 ETH", total: "0.0007815 ETH" })
    expect(gas.not_read).toEqual([])
    const oracleCalls = fake.requestsOf("eth_call")
    expect(oracleCalls.length).toBeGreaterThan(0)
    expect(new Set(oracleCalls.map(([, block]) => block))).toEqual(new Set(["0x64"]))
  })

  test("Mantle: the L1 fee in MNT through the token ratio", async () => {
    const { fake, read } = setup("mantle")
    fake.oracle = { l1Fee: 10n ** 12n, operatorFee: 0n, tokenRatio: 3n }
    expect((await read()).costs.native_transfer.l1_data).toBe("0.000003 MNT")
  })

  test("an oracle that fails is null with the part named, and the rest still read", async () => {
    const { fake, read } = setup("mantle")
    fake.oracle = { l1Fee: 10n ** 12n, operatorFee: "revert", tokenRatio: 1n }
    const gas = await read()
    expect(gas.costs.native_transfer).toMatchObject({
      execution: "0.000252 MNT",
      l1_data: null,
      operator: null,
      total: null,
    })
    expect(gas.costs.token_transfer).toMatchObject({ l1_data: null, operator: null, total: null })
    expect(gas.priority_fee_gwei).toEqual({ low: "2", medium: "3", high: "6" })
    expect(gas.not_read).toEqual(["l1_data", "operator"])
  })

  test("a node that fails the oracle read is null too, and never a failure of the read", async () => {
    const { fake, read } = setup("base")
    fake.inject("eth_call", { http: { status: 500, body: "Internal Server Error" } })
    fake.inject("eth_call", { http: { status: 500, body: "Internal Server Error" } })
    const gas = await read()
    expect(gas.costs.native_transfer).toMatchObject({ l1_data: null, total: null })
    expect(gas.not_read).toContain("l1_data")
  })

  test("Linea: its L1 data is priced only by linea_estimateGas for a real sender, so it is not read", async () => {
    const { fake, read } = setup("linea")
    const gas = await read()
    expect(gas.costs.native_transfer).toMatchObject({ l1_data: null, operator: "0 ETH", total: null })
    expect(gas.not_read).toEqual(["l1_data"])
    expect(fake.requestsOf("linea_estimateGas")).toHaveLength(0)
  })
})
