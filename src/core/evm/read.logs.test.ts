import { beforeEach, describe, expect, test } from "bun:test"
import { word } from "./abi"
import { IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { abiEvent } from "./read.contract.fixtures"
import { setupRead, TOPICS, transferLog, wrappedLog } from "./read.fixtures"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

const TRANSFER_SIGNATURE = "Transfer(address indexed from, address indexed to, uint256 value)"
const TRANSFER_ABI = [abiEvent("Transfer", ["indexed address", "indexed address", "uint256"])]

const UNKNOWN_TOPIC = `0x${"11".repeat(32)}`

/** A log of an event no standard and no ABI here knows. */
const unknownLog = (data = 1n) => ({ address: TOKEN_ADDRESS, topics: [UNKNOWN_TOPIC], data: `0x${word(data)}` })

beforeEach(resetVerifiedCache)

function setup() {
  const rig = setupRead()
  rig.fake.addContract(TOKEN_ADDRESS)
  return {
    ...rig,
    read: async (args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "logs", address: TOKEN_ADDRESS, ...args })).logs!,
    logs: (from: number, to: number) => {
      for (let block = from; block <= to; block++) {
        rig.fake.addLog(block, transferLog(TOKEN_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, BigInt(block)))
      }
    },
  }
}

describe("logs: decoding", () => {
  test("events newest first, decoded through the verified ABI", async () => {
    const { fake, services, read } = setup()
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TRANSFER_ABI })
    fake.addLog(40, transferLog(TOKEN_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, 5n), `0x${"aa".repeat(32)}`)
    fake.addLog(60, transferLog(TOKEN_ADDRESS, HARDHAT_ADDRESS_1, HARDHAT_ADDRESS_0, 9n), `0x${"bb".repeat(32)}`)
    fake.addLog(60, unknownLog(), `0x${"cc".repeat(32)}`)

    const result = await read()

    expect(result).toMatchObject({
      chain: "ethereum",
      address: TOKEN_ADDRESS,
      ens: null,
      event: null,
      events_more: false,
      abi: { contract: { status: "verified" }, implementation: null },
    })
    expect(result.events.map(({ block, transaction, index }) => [block, transaction, index])).toEqual([
      ["60", `0x${"cc".repeat(32)}`, 1],
      ["60", `0x${"bb".repeat(32)}`, 0],
      ["40", `0x${"aa".repeat(32)}`, 0],
    ])
    expect(result.events[1]).toMatchObject({
      signatures: "not_needed",
      decoding: {
        source: "verified",
        name: "Transfer",
        signature: "Transfer(address,address,uint256)",
        inputs: [
          { name: null, type: "address", value: HARDHAT_ADDRESS_1 },
          { name: null, type: "address", value: HARDHAT_ADDRESS_0 },
          { name: null, type: "uint256", value: "9" },
        ],
      },
    })
    expect(result.events[0]?.decoding).toMatchObject({ source: "unknown" })
    expect(result.events[0]).toMatchObject({ signatures: "read", topics: [UNKNOWN_TOPIC], data: `0x${word(1n)}` })
    expect(result.events[1]?.topics).toBeUndefined()
  })

  test("an event given as a signature filters, and decodes a contract with no verified ABI", async () => {
    const { fake, read } = setup()
    fake.addLog(40, transferLog(TOKEN_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, 5n))
    fake.addLog(41, wrappedLog(TOKEN_ADDRESS, HARDHAT_ADDRESS_0, 1n))

    const result = await read({ event: TRANSFER_SIGNATURE })

    expect(result.event).toEqual({ signature: "Transfer(address,address,uint256)", topic0: TOPICS.transfer })
    expect(result.events).toHaveLength(1)
    expect(result.events[0]?.decoding).toMatchObject({
      source: "verified",
      origin: "contract",
      inputs: [{ name: "from" }, { name: "to" }, { name: "value", value: "5" }],
    })
    expect(fake.requestsOf("eth_getLogs")[0]?.[0]).toMatchObject({ address: TOKEN_ADDRESS, topics: [TOPICS.transfer] })
  })

  test("an event given as a topic hash filters; the log is decoded as a known standard", async () => {
    const { fake, read } = setup()
    fake.addLog(40, transferLog(TOKEN_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, 5n))
    fake.addLog(41, wrappedLog(TOKEN_ADDRESS, HARDHAT_ADDRESS_0, 1n))
    const result = await read({ event: TOPICS.transfer.toUpperCase().replace("0X", "0x") })
    expect(result.event).toEqual({ signature: null, topic0: TOPICS.transfer })
    expect(result.events.map((event) => event.block)).toEqual(["40"])
    expect(result.events[0]?.decoding).toMatchObject({ source: "known", name: "Transfer" })
  })

  test("a proxy's events are decoded through the implementation's ABI", async () => {
    const { fake, services, read } = setup()
    fake.setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    fake.addContract(IMPLEMENTATION_ADDRESS)
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: TRANSFER_ABI })
    fake.addLog(40, transferLog(TOKEN_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, 5n))
    const result = await read({ to_block: 90 })
    expect(result.abi).toMatchObject({ contract: { status: "unverified" }, implementation: { status: "verified" } })
    expect(result.events[0]?.decoding).toMatchObject({ source: "verified", origin: "implementation" })
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("an ENS name is resolved and shown", async () => {
    const { fake, read } = setup()
    fake.addEnsName("token.eth", TOKEN_ADDRESS.toLowerCase())
    expect(await read({ address: "Token.eth" })).toMatchObject({ address: TOKEN_ADDRESS, ens: "token.eth" })
  })

  test("a lookup that failed is not_read, and the log keeps its raw data", async () => {
    const { fake, services, read } = setup()
    services.sourcify.fail(1, TOKEN_ADDRESS, 500)
    services.signatures.failure = 500
    fake.addLog(40, unknownLog())
    const result = await read()
    expect(result.abi.contract.status).toBe("not_read")
    expect(result.events[0]).toMatchObject({ signatures: "not_read", decoding: { source: "unknown" } })
  })
})

describe("logs: the range", () => {
  test("by default the last 1000 blocks ending at the latest block, read once", async () => {
    const { fake, read } = setup()
    fake.blockNumber = 5_000n
    const result = await read()
    expect(result.coverage).toEqual({
      from_block: "4001",
      to_block: "5000",
      complete: true,
      unread_ranges: [],
      stopped: null,
      failure: null,
    })
    expect(fake.requestsOf("eth_getLogs")).toHaveLength(1)
    expect(fake.requestsOf("eth_getLogs")[0]?.[0]).toMatchObject({ fromBlock: "0xfa1", toBlock: "0x1388" })
  })

  test("a chain shorter than the window is read from block 0", async () => {
    const { read } = setup()
    expect((await read()).coverage).toMatchObject({ from_block: "0", to_block: "100" })
  })

  test("a range of exactly 50000 blocks is read; one block more is refused, naming the cap", async () => {
    const { fake, read } = setup()
    fake.blockNumber = 60_000n
    expect((await read({ from_block: 5_001, to_block: 55_000 })).coverage.from_block).toBe("5001")
    await expect(read({ from_block: 5_000, to_block: 55_000 })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("at most 50000 blocks"),
    })
    await expect(read({ from_block: 5_000 })).rejects.toMatchObject({ code: "invalid_argument" })
  })

  test("a reversed range is refused before any request, and so is one above the latest block", async () => {
    const { fake, read } = setup()
    await expect(read({ from_block: 50, to_block: 10 })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("above `to_block`"),
    })
    expect(fake.requests).toHaveLength(0)
    await expect(read({ from_block: 500 })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(read({ to_block: 500 })).rejects.toMatchObject({ code: "not_found" })
  })

  test("a request the node refuses is split, and what the budget leaves is named unread", async () => {
    const { fake, logs, read } = setup()
    fake.blockNumber = 5_000n
    fake.maxLogRange = 100n
    fake.logRefusal = "range"
    logs(4_990, 4_999)
    logs(4_001, 4_003)
    const result = await read()
    expect(result.coverage).toMatchObject({ from_block: "4001", to_block: "5000", complete: false, stopped: "budget" })
    expect(result.coverage.unread_ranges.length).toBeGreaterThan(0)
    expect(result.events.map((event) => event.block)).toEqual([
      "4999",
      "4998",
      "4997",
      "4996",
      "4995",
      "4994",
      "4993",
      "4992",
      "4991",
      "4990",
    ])
    expect(result.events_more).toBe(false)
  })

  test("a failure ends the scan, is in the coverage, and names the blocks it left", async () => {
    const { fake, logs, read } = setup()
    fake.blockNumber = 20_000n
    logs(19_000, 19_002)
    logs(11_000, 11_002)
    fake.failLogs(undefined, 1)
    const result = await read({ from_block: 10_000 })
    expect(result.coverage).toMatchObject({
      from_block: "10000",
      to_block: "20000",
      complete: false,
      failure: expect.stringContaining("internal error"),
    })
    expect(result.coverage.unread_ranges).toEqual([{ from: "10000", to: "15000" }])
    expect(result.events.map((event) => event.block)).toEqual(["19002", "19001", "19000"])
  })
})

describe("logs: the limit", () => {
  test("at most `limit` events, the newest, and events_more says there may be more", async () => {
    const { logs, read } = setup()
    logs(10, 16)
    const cut = await read({ limit: 3 })
    expect(cut.events.map((event) => event.block)).toEqual(["16", "15", "14"])
    expect(cut.events_more).toBe(true)
    const all = await read({ limit: 7 })
    expect(all.events).toHaveLength(7)
    expect(all.events_more).toBe(false)
    expect((await read()).events).toHaveLength(7)
  })

  test("a scan that stopped at the limit with blocks left says so in the coverage", async () => {
    const { fake, logs, read } = setup()
    fake.blockNumber = 20_000n
    logs(19_990, 19_992)
    const result = await read({ limit: 2, from_block: 10_000 })
    expect(result.events.map((event) => event.block)).toEqual(["19992", "19991"])
    expect(result.events_more).toBe(true)
    expect(result.coverage).toMatchObject({ complete: false, stopped: "want" })
    expect(result.coverage.unread_ranges).toEqual([{ from: "10000", to: "15000" }])
  })

  test("the limit is from 1 to 200 and at most 200 events are decoded", async () => {
    const { logs, read } = setup()
    logs(1, 100)
    for (const limit of [0, 201, 1.5]) await expect(read({ limit })).rejects.toMatchObject({ code: "invalid_argument" })
    expect((await read({ limit: 200 })).events).toHaveLength(100)
  })
})

describe("logs: what is refused", () => {
  test("an event that is no event signature, no hash and not filterable is invalid_argument", async () => {
    const { fake, read } = setup()
    for (const event of ["nothing", "function foo()", "error Oops()", "Transfer(uint256) anonymous", "0x1234"]) {
      await expect(read({ event })).rejects.toMatchObject({ code: "invalid_argument" })
    }
    expect(fake.requestsOf("eth_getLogs")).toHaveLength(0)
  })
})
