import { describe, expect, test } from "bun:test"
import { evmChain } from "../chains/evm"
import { evmClient } from "../rpc/client"
import { fakeRpc } from "../rpc/testing"
import { mergeCoverage, scanLogs, type ScanCoverage } from "./logs.scan"
import { transferLog, TOPICS } from "./read.fixtures"
import { FakeEvmChain, type FakeLogRefusal } from "./testing"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

const USDT_ADDRESS = "0xdAC17F958D2ee523a2206206994597C13D831ec7"
const USDC_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const FILTER = { topics: [TOPICS.transfer] }
const WHOLE = { from: 0n, to: 100n }

function setup(blocks: number[]) {
  const fake = new FakeEvmChain("ethereum")
  for (const block of blocks)
    fake.addLog(block, transferLog(USDT_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, BigInt(block)))
  return { fake, client: fake.client() }
}

const blocksOf = (logs: { block: bigint }[]) => logs.map((log) => Number(log.block))
const sent = (fake: FakeEvmChain) =>
  fake.requestsOf("eth_getLogs").map(([filter]) => {
    const { fromBlock, toBlock } = filter as { fromBlock: string; toBlock: string }
    return [Number(BigInt(fromBlock)), Number(BigInt(toBlock))]
  })

describe("scanLogs", () => {
  test("reads chunk by chunk from the newest block, newest logs first, every request at fixed numbers", async () => {
    const { fake, client } = setup([5, 25, 55, 55, 95])

    const scan = await scanLogs(client, FILTER, WHOLE, { chunk: 30n })

    expect(blocksOf(scan.logs)).toEqual([95, 55, 55, 25, 5])
    expect(scan.logs.filter((log) => log.block === 55n).map((log) => log.index)).toEqual([1, 0])
    expect(scan.coverage).toEqual({
      from_block: "0",
      to_block: "100",
      complete: true,
      unread_ranges: [],
      stopped: null,
    })
    expect(scan.failure).toBeNull()
    expect(sent(fake)).toEqual([
      [71, 100],
      [41, 70],
      [11, 40],
      [0, 10],
    ])
    for (const [params] of fake.requestsOf("eth_getLogs")) {
      expect((params as { fromBlock: string }).fromBlock).toMatch(/^0x[0-9a-f]+$/)
      expect((params as { toBlock: string }).toBlock).toMatch(/^0x[0-9a-f]+$/)
    }
  })

  test("a log keeps its address, topics, data, transaction and place in lower case", async () => {
    const { client } = setup([40])
    const [log] = (await scanLogs(client, FILTER, WHOLE)).logs
    expect(log).toMatchObject({
      address: USDT_ADDRESS.toLowerCase(),
      topics: [TOPICS.transfer, expect.any(String), expect.any(String)],
      data: `0x${"0".repeat(62)}28`,
      block: 40n,
      index: 0,
    })
    expect(log?.hash).toMatch(/^0x[0-9a-f]{64}$/)
  })

  test("the logs of a mined transaction's receipt are found, with its hash, ahead of those added to the block directly", async () => {
    const { fake, client } = setup([50])
    const receipt = fake.addTransaction({
      from: HARDHAT_ADDRESS_0,
      block: 50n,
      logs: [transferLog(USDC_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, 7n)],
    })

    const { logs } = await scanLogs(client, FILTER, WHOLE)

    expect(logs.map((log) => [log.address, log.index, log.hash])).toEqual([
      [USDT_ADDRESS.toLowerCase(), 1, expect.stringMatching(/^0x[0-9a-f]{64}$/)],
      [USDC_ADDRESS.toLowerCase(), 0, receipt.tx.hash],
    ])
  })

  test("the address and topic filters are sent as given: null for any, an array for any of them", async () => {
    const { fake, client } = setup([40])
    fake.addLog(41, transferLog(USDC_ADDRESS, HARDHAT_ADDRESS_1, HARDHAT_ADDRESS_0, 1n))
    const to = `0x${"0".repeat(24)}${HARDHAT_ADDRESS_0.slice(2).toLowerCase()}`

    const toOwner = await scanLogs(client, { topics: [TOPICS.transfer, null, to] }, WHOLE)
    const byToken = await scanLogs(
      client,
      { address: [USDT_ADDRESS, USDC_ADDRESS], topics: [[TOPICS.transfer, TOPICS.deposit]] },
      WHOLE,
    )
    const one = await scanLogs(client, { address: USDC_ADDRESS, topics: [] }, WHOLE)

    expect(blocksOf(toOwner.logs)).toEqual([41])
    expect(blocksOf(byToken.logs)).toEqual([41, 40])
    expect(blocksOf(one.logs)).toEqual([41])
  })

  test("World Chain's wording under a 400 is a range to split, not a failure", async () => {
    const cap = 100n
    const message =
      "You can make eth_getLogs requests with up to a 100 block range. Based on your parameters, this block range should work: [0x24e430d, 0x24e4370]"
    const { fetch, requests } = fakeRpc({
      eth_getLogs: (request) => {
        const [{ fromBlock, toBlock }] = request.params as [{ fromBlock: string; toBlock: string }]
        if (BigInt(toBlock) - BigInt(fromBlock) + 1n <= cap) return { result: [] }
        const error = { code: -32600, message }
        return { http: { status: 400, body: { jsonrpc: "2.0", id: request.id, error } } }
      },
    })

    const scan = await scanLogs(evmClient(evmChain("ethereum"), { fetch }), FILTER, { from: 0n, to: 199n })

    expect(scan.coverage.complete).toBe(true)
    expect(scan.failure).toBeNull()
    expect(requests.map((request) => request.method)).toEqual(["eth_getLogs", "eth_getLogs", "eth_getLogs"])
  })

  test.each(["results", "range", "http413", "http400", "http400_plan"] as FakeLogRefusal[])(
    "a range refused as too large (%s) is split in halves and read within the budget",
    async (refusal) => {
      const { fake, client } = setup([3, 40, 77, 99])
      fake.maxLogRange = 30n
      fake.logRefusal = refusal

      const scan = await scanLogs(client, FILTER, WHOLE, { chunk: 101n, budget: 24 })

      expect(blocksOf(scan.logs)).toEqual([99, 77, 40, 3])
      expect(scan.coverage.complete).toBe(true)
      expect(scan.failure).toBeNull()
      expect(sent(fake)).toEqual([
        [0, 100],
        [51, 100],
        [76, 100],
        [51, 75],
        [0, 50],
        [26, 50],
        [0, 25],
      ])
    },
  )

  test("a split range is read newest half first, so the logs stay newest first", async () => {
    const { fake, client } = setup([10, 90])
    fake.maxLogRange = 60n
    const scan = await scanLogs(client, FILTER, WHOLE, { chunk: 101n })
    expect(sent(fake)).toEqual([
      [0, 100],
      [51, 100],
      [0, 50],
    ])
    expect(blocksOf(scan.logs)).toEqual([90, 10])
  })

  test("a split spends the budget; what it cannot read is unread, and the scan says it stopped on the budget", async () => {
    const { fake, client } = setup([10, 90])
    fake.maxLogRange = 60n
    const scan = await scanLogs(client, FILTER, WHOLE, { chunk: 101n, budget: 2 })
    expect(blocksOf(scan.logs)).toEqual([90])
    expect(scan.coverage).toEqual({
      from_block: "0",
      to_block: "100",
      complete: false,
      unread_ranges: [{ from: "0", to: "50" }],
      stopped: "budget",
    })
    expect(sent(fake)).toHaveLength(2)
  })

  test("one block that is refused cannot be split: it and everything older are unread, and the failure is named", async () => {
    const { fake, client } = setup([95, 3])
    fake.maxLogRange = 0n

    const scan = await scanLogs(client, FILTER, { from: 0n, to: 100n }, { chunk: 100n })

    expect(scan.logs).toEqual([])
    expect(scan.coverage.complete).toBe(false)
    expect(scan.coverage.unread_ranges).toEqual([{ from: "0", to: "100" }])
    expect(scan.failure).toContain("upstream_error")
  })

  test("the budget ends the scan with the logs read and the older blocks unread", async () => {
    const { client } = setup([5, 85, 95])

    const scan = await scanLogs(client, FILTER, WHOLE, { chunk: 10n, budget: 2 })

    expect(blocksOf(scan.logs)).toEqual([95, 85])
    expect(scan.coverage).toEqual({
      from_block: "0",
      to_block: "100",
      complete: false,
      unread_ranges: [{ from: "0", to: "80" }],
      stopped: "budget",
    })
    expect(scan.failure).toBeNull()
  })

  test("a failure that is not about size keeps what was read and names the rest unread", async () => {
    const { fake, client } = setup([5, 55, 95])
    fake.failLogs(undefined, 2)

    const scan = await scanLogs(client, FILTER, WHOLE, { chunk: 30n })

    expect(blocksOf(scan.logs)).toEqual([95, 55])
    expect(scan.coverage.complete).toBe(false)
    expect(scan.coverage.unread_ranges).toEqual([{ from: "0", to: "40" }])
    expect(scan.coverage.stopped).toBeNull()
    expect(scan.failure).toContain("upstream_error")
    expect(sent(fake)).toHaveLength(3)
  })

  test("a rate limit is not a size refusal: the scan stops with what it has", async () => {
    const { fake, client } = setup([95])
    fake.failLogs({ http: { status: 429 } }, 1)
    const scan = await scanLogs(client, FILTER, WHOLE, { chunk: 30n })
    expect(blocksOf(scan.logs)).toEqual([95])
    expect(scan.failure).toContain("rate_limited")
    expect(scan.coverage.unread_ranges).toEqual([{ from: "0", to: "70" }])
  })

  test("it stops after the chunk that brings the logs to the number wanted", async () => {
    const { fake, client } = setup([5, 60, 85, 95])

    const scan = await scanLogs(client, FILTER, WHOLE, { chunk: 30n, want: 3 })

    expect(blocksOf(scan.logs)).toEqual([95, 85, 60])
    expect(scan.coverage).toEqual({
      from_block: "0",
      to_block: "100",
      complete: false,
      unread_ranges: [{ from: "0", to: "40" }],
      stopped: "want",
    })
    expect(sent(fake)).toHaveLength(2)
  })

  test("a scan that has read everything is not stopped, whatever it wanted", async () => {
    const { client } = setup([95])
    const scan = await scanLogs(client, FILTER, { from: 90n, to: 100n }, { want: 5 })
    expect(scan.coverage).toMatchObject({ complete: true, stopped: null, unread_ranges: [] })
  })

  test("a range of one block, and an empty one", async () => {
    const { fake, client } = setup([50])
    expect(blocksOf((await scanLogs(client, FILTER, { from: 50n, to: 50n })).logs)).toEqual([50])
    const empty = await scanLogs(client, FILTER, { from: 60n, to: 59n })
    expect(empty.coverage.complete).toBe(true)
    expect(fake.requestsOf("eth_getLogs")).toHaveLength(1)
  })

  test("a chunk or a budget below 1 is a bug, not a request", async () => {
    const { client } = setup([])
    await expect(scanLogs(client, FILTER, WHOLE, { chunk: 0n })).rejects.toMatchObject({ code: "internal_error" })
    await expect(scanLogs(client, FILTER, WHOLE, { budget: 0 })).rejects.toMatchObject({ code: "internal_error" })
  })
})

describe("mergeCoverage", () => {
  const coverage = (unread: [string, string][], stopped: ScanCoverage["stopped"] = null): ScanCoverage => ({
    from_block: "0",
    to_block: "100",
    complete: unread.length === 0,
    unread_ranges: unread.map(([from, to]) => ({ from, to })),
    stopped,
  })

  test("is complete only when every scan is, and unread wherever any scan did not read, joined where they touch", () => {
    const merged = mergeCoverage([
      coverage([["0", "40"]], "want"),
      coverage([["30", "60"]], "budget"),
      coverage([["61", "70"]]),
    ])
    expect(merged).toEqual({
      from_block: "0",
      to_block: "100",
      complete: false,
      unread_ranges: [{ from: "0", to: "70" }],
      stopped: "want",
    })
    expect(mergeCoverage([coverage([]), coverage([])])).toMatchObject({
      complete: true,
      unread_ranges: [],
      stopped: null,
    })
  })

  test("keeps apart ranges that do not touch, newest first", () => {
    const merged = mergeCoverage([coverage([["0", "10"]]), coverage([["50", "60"]])])
    expect(merged.unread_ranges).toEqual([
      { from: "50", to: "60" },
      { from: "0", to: "10" },
    ])
  })
})
