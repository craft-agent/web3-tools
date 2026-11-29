import { beforeEach, describe, expect, test } from "bun:test"
import { base64 } from "@scure/base"
import { invoke } from "../tool"
import { decodeLegacyMessage } from "./message"
import { defineSolanaRead } from "./read"
import { CTX } from "./read.decode.fixtures"
import type { FeesResult } from "./read.fees.schema"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"

const BUSY = testAddress(1)
const QUIET = testAddress(2)

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
})

async function fees(args: Record<string, unknown> = {}): Promise<FeesResult> {
  const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })
  const { fees: result } = await invoke(tool, { method: "fees", chain: "solana", ...args }, CTX)
  if (result === undefined) throw new Error("the call returned no fees")
  return result
}

/** Prices for the last `zeros + paid.length` slots: the newest `paid.length` slots paid `paid`, the older ones nothing. */
function prices(paid: number[], zeros: number): bigint[] {
  return [...paid.map(BigInt), ...Array.from({ length: zeros }, () => 0n)]
}

describe("fees: the prices recent slots took", () => {
  test("gives percentiles over every slot, the slots that took nothing included, and the share that paid", async () => {
    cluster.priorityFees = prices([100, 200, 300, 400, 5000], 15)

    const result = await fees()

    expect(result.priority_fee_micro_lamports).toEqual({ p25: "0", p50: "0", p75: "0", p90: "300", max: "5000" })
    expect(result.nonzero_share).toBe(25)
    expect(result.accounts).toEqual([])
  })

  test("takes the nearest rank, so a quarter of paying slots puts the median at the lowest price that is paid", async () => {
    cluster.priorityFees = prices([10, 20, 30, 40], 0)

    const result = await fees()

    expect(result.priority_fee_micro_lamports).toEqual({ p25: "10", p50: "20", p75: "30", p90: "40", max: "40" })
    expect(result.nonzero_share).toBe(100)
  })

  test("gives the share to one decimal", async () => {
    cluster.priorityFees = prices([7], 2)

    expect((await fees()).nonzero_share).toBe(33.3)
  })

  test("names the oldest and newest slot the node listed", async () => {
    cluster.priorityFees = prices([1, 2, 3], 7)

    expect((await fees()).slots).toEqual({ from: "1991", to: "2000" })
  })

  test("passes the accounts through to the node and echoes them", async () => {
    cluster.priorityFees = prices([1], 3)
    cluster.accountPriorityFees.set(BUSY, prices([9000, 8000], 2))

    const scoped = await fees({ accounts: [BUSY, QUIET] })
    const wide = await fees()

    expect(cluster.requestsOf("getRecentPrioritizationFees")).toEqual([[[BUSY, QUIET]], [[]]])
    expect(scoped.accounts).toEqual([BUSY, QUIET])
    expect(scoped.priority_fee_micro_lamports?.max).toBe("9000")
    expect(wide.priority_fee_micro_lamports?.max).toBe("1")
  })

  test("takes up to 128 addresses, and refuses more or one that is no address", async () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => testAddress(1000 + index))

    expect((await fees({ accounts: many(128) })).accounts).toHaveLength(128)
    await expect(fees({ accounts: many(129) })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(fees({ accounts: ["nope"] })).rejects.toMatchObject({ code: "invalid_argument" })
  })

  test("says so when the node lists no slots, and gives no figure", async () => {
    cluster.priorityFees = []

    expect(await fees()).toMatchObject({
      priority_fee_micro_lamports: null,
      nonzero_share: null,
      slots: null,
      example: null,
      not_read: [expect.stringContaining("no recent prioritization fees")],
    })
  })

  test("a node that fails is upstream_error", async () => {
    cluster.inject("getRecentPrioritizationFees", { http: { status: 500, body: "down" } })

    await expect(fees()).rejects.toMatchObject({ code: "upstream_error" })
  })
})

describe("fees: the base fee", () => {
  test("is the cluster's price of a one-signature message, in lamports and SOL, from a sample transfer never signed", async () => {
    cluster.priorityFees = prices([100], 0)

    const result = await fees()

    expect(result.base_fee_per_signature).toEqual({ lamports: "5000", sol: "0.000005 SOL" })
    const [[message]] = cluster.requestsOf("getFeeForMessage") as [[string, unknown]]
    const sample = decodeLegacyMessage(base64.decode(message))
    expect(sample.recentBlockhash).toBe(cluster.latestBlockhash)
    expect(sample.instructions).toHaveLength(1)
    expect(sample.instructions[0].accounts).toHaveLength(2)
    expect(cluster.requestsOf("sendTransaction")).toEqual([])
  })

  test("is what the cluster answers, not a constant", async () => {
    cluster.inject("getFeeForMessage", { result: { context: { slot: 2000 }, value: 7500 } })

    expect((await fees()).base_fee_per_signature).toEqual({ lamports: "7500", sol: "0.0000075 SOL" })
  })

  test("is null and not_read when the request fails, the rest of the result kept", async () => {
    cluster.priorityFees = prices([200_000], 0)
    cluster.inject("getFeeForMessage", { http: { status: 500, body: "down" } })

    const result = await fees()

    expect(result.base_fee_per_signature).toBeNull()
    expect(result.not_read).toEqual([expect.stringContaining("The base fee was not read")])
    expect(result.priority_fee_micro_lamports).not.toBeNull()
    expect(result.example?.p50).toEqual({ priority_fee_lamports: "200", total_lamports: null, total: null })
  })

  test("is null and not_read when the cluster does not take the blockhash of the sample", async () => {
    cluster.priorityFees = prices([100], 0)
    cluster.inject("getFeeForMessage", { result: { context: { slot: 2000 }, value: null } })

    const result = await fees()

    expect(result.base_fee_per_signature).toBeNull()
    expect(result.not_read).toEqual([expect.stringContaining("The base fee was not read")])
  })

  test("is null and not_read when no blockhash could be read to price the sample", async () => {
    cluster.inject("getLatestBlockhash", { error: { code: -32005, message: "Node is unhealthy" } })

    expect((await fees()).base_fee_per_signature).toBeNull()
  })
})

describe("fees: the example transfer", () => {
  test("costs the base fee and the priority fee of 1000 compute units at the median and the 75th percentile", async () => {
    cluster.priorityFees = prices([2_000_000, 4_000_000, 1_500_001, 100], 0)
    cluster.priorityFees.sort((a, b) => (a < b ? -1 : 1))

    const { example } = await fees()

    expect(example).toMatchObject({ compute_units: 1000 })
    expect(example?.assumption).toContain("assumption")
    expect(example?.p50).toEqual({
      priority_fee_lamports: "1501",
      total_lamports: "6501",
      total: "0.000006501 SOL",
    })
    expect(example?.p75).toEqual({
      priority_fee_lamports: "2000",
      total_lamports: "7000",
      total: "0.000007 SOL",
    })
  })

  test("is the base fee alone where nobody paid a priority fee", async () => {
    cluster.priorityFees = prices([], 5)

    expect((await fees()).example?.p75).toEqual({
      priority_fee_lamports: "0",
      total_lamports: "5000",
      total: "0.000005 SOL",
    })
  })
})

describe("fees: the arguments", () => {
  test("a call needs a chain and takes no address", async () => {
    const read = defineSolanaRead({ fetch: cluster.fetch, env: {} })
    await expect(invoke(read, { method: "fees" }, CTX)).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(invoke(read, { method: "fees", chain: "solana", address: BUSY }, CTX)).rejects.toMatchObject({
      message: expect.stringContaining("takes no `address`"),
    })
  })
})
