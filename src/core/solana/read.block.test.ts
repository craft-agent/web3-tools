import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import type { FetchLike } from "../rpc/client"
import { invoke } from "../tool"
import { hashOf } from "./message.decode.fixtures"
import { defineSolanaRead } from "./read"
import type { BlockResult } from "./read.block.schema"
import { CTX } from "./read.decode.fixtures"
import { instruction, landedTransaction, signatureText } from "./read.transaction.fixtures"
import { testAddress } from "./testing"
import { FakeSolanaCluster, type FakeTransactionInit } from "./testing.cluster"

const SYSTEM = SOLANA_PROGRAMS.systemProgram
const TOKEN = SOLANA_PROGRAMS.tokenProgram
const VOTE = SOLANA_PROGRAMS.voteProgram
const LEADER = testAddress(70)
const SLOT = 1990n
/** The time of slot 1990: 1,700,000,000 seconds and one more for each slot. */
const SLOT_TIME = "2023-11-14T22:46:30Z"

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
})

function readerOf(fetch: FetchLike = cluster.fetch) {
  return defineSolanaRead({ fetch, env: {} })
}

async function block(args: Record<string, unknown> = {}): Promise<BlockResult> {
  const { block: result } = await invoke(readerOf(), { method: "block", chain: "solana", ...args }, CTX)
  if (result === undefined) throw new Error("the call returned no block")
  return result
}

type Called = {
  fill: number
  programs: string[]
  fee?: bigint
  signatures?: number
  err?: unknown
  units?: number
  version?: "legacy" | "0" | "1"
}

/** A transaction of the block of {@link SLOT} that calls each of `programs` once, which pays `fee` for `signatures` signatures. */
function transaction({
  fill,
  programs,
  fee = 5000n,
  signatures = 1,
  err,
  units = 100,
  version,
}: Called): FakeTransactionInit {
  const landed = landedTransaction({
    signature: signatureText(fill),
    version,
    keys: [testAddress(80 + fill), ...programs],
    readonlyUnsigned: programs.length,
    instructions: programs.map((_, index) => instruction(index + 1, [0])),
    meta: { fee, err, computeUnitsConsumed: units },
  })
  return {
    ...landed,
    slot: SLOT,
    message: { ...landed.message, header: { ...landed.message.header, requiredSignatures: signatures } },
  }
}

/** A block of two vote transactions and three others: one with a priority fee, one that failed with two signatures, one plain. */
function mixedBlock() {
  cluster
    .addTransaction(transaction({ fill: 1, programs: [VOTE], units: 2100 }))
    .addTransaction(transaction({ fill: 2, programs: [VOTE], units: 2100 }))
    .addTransaction(transaction({ fill: 3, programs: [SYSTEM, SYSTEM, TOKEN], fee: 7000n, units: 300 }))
    .addTransaction(
      transaction({
        fill: 4,
        programs: [SYSTEM],
        fee: 10_000n,
        signatures: 2,
        err: { InstructionError: [0, "InvalidAccountData"] },
        units: 50,
      }),
    )
    .addTransaction(transaction({ fill: 5, programs: [TOKEN], units: 450 }))
}

describe("block: what a block holds", () => {
  test("counts its transactions by kind: vote, non-vote and the failed among the non-vote", async () => {
    mixedBlock()

    const { transactions } = await block({ slot: 1990 })

    expect(transactions).toEqual({ total: 5, vote: 2, non_vote: 3, failed: 1 })
  })

  test("splits the fees into the signature fee of 5000 lamports each and the rest", async () => {
    mixedBlock()

    const { fees, compute_units } = await block({ slot: 1990 })

    expect(fees).toEqual({ total: "0.000032 SOL", base: "0.00003 SOL", priority: "0.000002 SOL" })
    expect(compute_units).toBe(2100 * 2 + 300 + 50 + 450)
  })

  test("reads a block that holds a version 1 transaction, its fee beyond the signatures counting as priority fee", async () => {
    cluster.addTransaction(transaction({ fill: 1, programs: [SYSTEM], fee: 5101n, version: "1" }))

    const { transactions, fees } = await block({ slot: 1990 })

    expect(transactions).toEqual({ total: 1, vote: 0, non_vote: 1, failed: 0 })
    expect(fees).toEqual({ total: "0.000005101 SOL", base: "0.000005 SOL", priority: "0.000000101 SOL" })
  })

  test("names the leader and its fee reward, and no other kind of reward", async () => {
    mixedBlock()
    cluster.setRewards(SLOT, [
      { pubkey: testAddress(71), lamports: 3n, rewardType: "Rent" },
      { pubkey: LEADER, lamports: 12_345n, rewardType: "Fee" },
    ])

    const result = await block({ slot: 1990 })

    expect(result.leader).toBe(LEADER)
    expect(result.leader_reward).toBe("0.000012345 SOL")
  })

  test("has no leader when the block lists no fee reward", async () => {
    mixedBlock()

    expect(await block({ slot: 1990 })).toMatchObject({ leader: null, leader_reward: null })
  })

  test("lists the programs most called by the non-vote transactions, named from the chain table", async () => {
    mixedBlock()

    const { programs_called } = await block({ slot: 1990 })

    expect(programs_called).toEqual([
      { address: SYSTEM, name: "System Program", calls: 3 },
      { address: TOKEN, name: "Token Program", calls: 2 },
    ])
  })

  test("lists the top 5 programs, ties by address, and leaves a vote program out", async () => {
    const programs = Array.from({ length: 7 }, (_, index) => testAddress(90 + index))
    cluster
      .addTransaction(transaction({ fill: 1, programs }))
      .addTransaction(transaction({ fill: 2, programs: [VOTE] }))
      .addTransaction(transaction({ fill: 3, programs: [programs[6]] }))

    const { programs_called } = await block({ slot: 1990 })

    const rest = [...programs.slice(0, 6)].sort()
    expect(programs_called.map(({ address }) => address)).toEqual([programs[6], ...rest.slice(0, 4)])
    expect(programs_called.map(({ calls }) => calls)).toEqual([2, 1, 1, 1, 1])
    expect(programs_called.every(({ name }) => name === null)).toBe(true)
  })

  test("gives the block's own figures: hashes, height, time and the explorer's page", async () => {
    const result = await block({})

    expect(result).toMatchObject({
      chain: "solana",
      slot: "2000",
      blockhash: cluster.latestBlockhash,
      parent_slot: "1999",
      block_height: "1000",
      time: "2023-11-14T22:46:40Z",
      timestamp: 1_700_002_000,
      transactions: { total: 0, vote: 0, non_vote: 0, failed: 0 },
      fees: { total: "0 SOL", base: "0 SOL", priority: "0 SOL" },
      programs_called: [],
      explorer: "https://explorer.solana.com/block/2000",
    })
    expect(result.previous_blockhash).not.toBe(result.blockhash)
  })

  test("links a devnet block to the devnet cluster", async () => {
    cluster = new FakeSolanaCluster("solana-devnet")

    const { block: result } = await invoke(readerOf(), { method: "block", chain: "solana-devnet", slot: 1990 }, CTX)

    expect(result?.explorer).toBe("https://explorer.solana.com/block/1990?cluster=devnet")
    expect(result?.time).toBe(SLOT_TIME)
  })
})

describe("block: which slot", () => {
  test("is the latest confirmed slot from getSlot when none is given, read in one getBlock", async () => {
    await block({})

    expect(cluster.requestsOf("getSlot")).toEqual([[{ commitment: "confirmed" }]])
    expect(cluster.requestsOf("getBlock")).toEqual([
      [
        2000,
        {
          encoding: "json",
          transactionDetails: "full",
          rewards: true,
          maxSupportedTransactionVersion: 1,
          commitment: "confirmed",
        },
      ],
    ])
  })

  test("is the one named, with no getSlot", async () => {
    await block({ slot: 1990 })

    expect(cluster.requestsOf("getSlot")).toEqual([])
    expect(cluster.requestsOf("getBlock")).toHaveLength(1)
  })

  test.each([[-1], [1.5], ["1990"]])("%p is not a slot", async (slot) => {
    await expect(block({ slot })).rejects.toMatchObject({ code: "invalid_argument" })
    expect(cluster.requests).toHaveLength(0)
  })

  test("a block needs a chain", async () => {
    await expect(invoke(readerOf(), { method: "block" }, CTX)).rejects.toMatchObject({ code: "invalid_argument" })
  })

  test("takes no signature, and fees and address take no slot", async () => {
    const read = readerOf()
    await expect(invoke(read, { method: "block", chain: "solana", signature: "x" }, CTX)).rejects.toMatchObject({
      message: expect.stringContaining("takes no `signature`"),
    })
    await expect(invoke(read, { method: "fees", chain: "solana", slot: 1 }, CTX)).rejects.toMatchObject({
      message: expect.stringContaining("takes no `slot`"),
    })
    await expect(
      invoke(read, { method: "address", chain: "solana", address: testAddress(1), slot: 1 }, CTX),
    ).rejects.toMatchObject({ message: expect.stringContaining("takes no `slot`") })
  })
})

describe("block: a slot with no block", () => {
  test("a skipped slot is not_found and names the slot", async () => {
    cluster.skipSlot(1995n)

    await expect(block({ slot: 1995 })).rejects.toMatchObject({
      code: "not_found",
      message: expect.stringContaining("slot 1995"),
      details: { slot: "1995" },
    })
  })

  test("a slot the cluster has not reached is not_found", async () => {
    await expect(block({ slot: 3000 })).rejects.toMatchObject({ code: "not_found", details: { slot: "3000" } })
  })

  test("a block the node answers null for is not_found", async () => {
    cluster.inject("getBlock", { result: null })

    await expect(block({ slot: 1990 })).rejects.toMatchObject({ code: "not_found" })
  })

  test("a slot the node's ledger cleaned up is no_history, and says where history is read", async () => {
    cluster.pruneBefore(1500n)

    await expect(block({ slot: 1400 })).rejects.toMatchObject({
      code: "upstream_error",
      details: { reason: "no_history", slot: "1400" },
      message: expect.stringMatching(/slot 1400.*HELIUS_API_KEY/),
    })
  })

  test("a block over the byte cap is an error that says it is too large, never a partial block", async () => {
    const tooLarge: FetchLike = async (url, init) => {
      const { method } = JSON.parse(String(init.body)) as { method: string }
      if (method !== "getBlock") return cluster.fetch(url, init)
      return new Response("{}", { headers: { "content-length": String(64 * 1024 * 1024) } })
    }

    await expect(
      invoke(readerOf(tooLarge), { method: "block", chain: "solana", slot: 1990 }, CTX),
    ).rejects.toMatchObject({
      code: "upstream_error",
      details: { reason: "too_large", slot: "1990" },
      message: expect.stringMatching(/slot 1990 is too large to read in full/),
    })
  })

  test("another failure of the node is passed on as it is", async () => {
    cluster.inject("getBlock", { http: { status: 500, body: "down" } })

    await expect(block({ slot: 1990 })).rejects.toMatchObject({ code: "upstream_error" })
  })

  test("an answer that is not a block is upstream_error", async () => {
    cluster.inject("getBlock", { result: { blockhash: hashOf(1) } })

    await expect(block({ slot: 1990 })).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining("not a block"),
    })
  })
})
