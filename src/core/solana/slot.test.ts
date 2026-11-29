import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { RpcRefusal } from "../rpc/client"
import { balanceAt, readAccounts, slotSummary, SlotRead, tokenAccountsByOwner } from "./slot"
import { FakeSolanaCluster } from "./testing.cluster"
import { testAddress } from "./testing"

const OWNER = testAddress(1)
const MINT = testAddress(2)
const MINT_2022 = testAddress(3)
const TOKEN_PROGRAM: string = SOLANA_PROGRAMS.tokenProgram
const TOKEN_2022_PROGRAM: string = SOLANA_PROGRAMS.token2022Program

/** The cluster's slot with the default block height: the slot offset and the first block. */
const START_SLOT = 2000n

let cluster: FakeSolanaCluster
let sleeps: number[]

function newRead(): SlotRead {
  return new SlotRead({
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
}

function configsOf(method: string): Record<string, unknown>[] {
  return cluster.requestsOf(method).map((params) => params.at(-1) as Record<string, unknown>)
}

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  sleeps = []
})

describe("readAccounts", () => {
  test("one request reads the accounts in order, null for one that is missing, at confirmed and with no minimum slot", async () => {
    cluster.setBalance(OWNER, 5_000_000n).addMint(MINT, { decimals: 6, supply: 42n })
    const read = newRead()

    const [wallet, missing, mint] = await readAccounts(cluster.client(), read, [OWNER, testAddress(9), MINT], {
      encoding: "jsonParsed",
    })

    expect(wallet).toMatchObject({ lamports: 5_000_000n, owner: SOLANA_PROGRAMS.systemProgram, space: 0 })
    expect(missing).toBeNull()
    expect(mint?.parsed).toMatchObject({ type: "mint", info: { decimals: 6, supply: "42" } })
    expect(cluster.requestsOf("getMultipleAccounts")).toEqual([
      [[OWNER, testAddress(9), MINT], { commitment: "confirmed", encoding: "jsonParsed" }],
    ])
    expect(slotSummary(read)).toEqual({ slot: START_SLOT.toString(), slots: null })
  })

  test("base64 gives the raw data", async () => {
    cluster.setAccount(OWNER, { data: new Uint8Array([1, 2, 3]) })

    const [account] = await readAccounts(cluster.client(), newRead(), [OWNER], { encoding: "base64" })

    expect(account?.data).toEqual(new Uint8Array([1, 2, 3]))
    expect(configsOf("getMultipleAccounts")[0]).toMatchObject({ encoding: "base64" })
  })

  test("no addresses is no request", async () => {
    expect(await readAccounts(cluster.client(), newRead(), [], { encoding: "jsonParsed" })).toEqual([])
    expect(cluster.requests).toHaveLength(0)
  })

  test("250 addresses go in 3 requests of 100, 100 and 50, in order, the later ones carrying the first slot", async () => {
    const addresses = Array.from({ length: 250 }, (_, index) => testAddress(100 + index))
    addresses.forEach((address, index) => cluster.setBalance(address, BigInt(index + 1)))
    const read = newRead()

    const accounts = await readAccounts(cluster.client(), read, addresses, { encoding: "base64" })

    expect(accounts.map((account) => account?.lamports)).toEqual(addresses.map((_, index) => BigInt(index + 1)))
    expect(cluster.requestsOf("getMultipleAccounts").map(([chunk]) => (chunk as string[]).length)).toEqual([
      100, 100, 50,
    ])
    expect(configsOf("getMultipleAccounts").map((config) => config.minContextSlot)).toEqual([
      undefined,
      Number(START_SLOT),
      Number(START_SLOT),
    ])
    expect(slotSummary(read)).toEqual({ slot: START_SLOT.toString(), slots: null })
  })

  test("a slot that advances between requests is named as slots from the first to the latest", async () => {
    const addresses = Array.from({ length: 250 }, (_, index) => testAddress(100 + index))
    cluster.onRequest = () => void cluster.advance(1)
    const read = newRead()

    await readAccounts(cluster.client(), read, addresses, { encoding: "base64" })

    expect(configsOf("getMultipleAccounts").map((config) => config.minContextSlot)).toEqual([
      undefined,
      Number(START_SLOT) + 1,
      Number(START_SLOT) + 1,
    ])
    expect(slotSummary(read)).toEqual({
      slot: (START_SLOT + 1n).toString(),
      slots: { from: (START_SLOT + 1n).toString(), to: (START_SLOT + 3n).toString() },
    })
  })

  test("a list that is not as long as the one asked for is upstream_error", async () => {
    cluster.inject("getMultipleAccounts", {
      result: { context: { slot: Number(START_SLOT) }, value: [null] },
    })

    await expect(
      readAccounts(cluster.client(), newRead(), [OWNER, MINT], { encoding: "base64" }),
    ).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining("not a list of accounts"),
    })
  })
})

describe("a node behind the read's slot", () => {
  async function readThenFallBehind(): Promise<SlotRead> {
    const read = newRead()
    await balanceAt(cluster.client(), read, OWNER)
    cluster.blockHeight -= 10n
    return read
  }

  test("is asked once more after a short wait, and the read goes on when it has caught up", async () => {
    cluster.setBalance(OWNER, 7n)
    const read = await readThenFallBehind()
    let calls = 0
    cluster.onRequest = () => {
      if (++calls === 2) cluster.blockHeight += 10n
    }

    const [account] = await readAccounts(cluster.client(), read, [OWNER], { encoding: "base64" })

    expect(account?.lamports).toBe(7n)
    expect(cluster.requestsOf("getMultipleAccounts")).toHaveLength(2)
    expect(sleeps).toEqual([400])
    expect(slotSummary(read)).toEqual({ slot: START_SLOT.toString(), slots: null })
  })

  test("that stays behind fails as upstream_error with reason behind_slot and the slot, after one retry", async () => {
    const read = await readThenFallBehind()

    const error = await readAccounts(cluster.client(), read, [OWNER], { encoding: "base64" }).catch(
      (reason: unknown) => reason,
    )

    expect(error).toMatchObject({
      code: "upstream_error",
      details: { reason: "behind_slot", slot: START_SLOT.toString() },
    })
    expect(error).not.toBeInstanceOf(RpcRefusal)
    expect(cluster.requestsOf("getMultipleAccounts")).toHaveLength(2)
    expect(sleeps).toEqual([400])
  })

  test("is never asked again for another refusal, which is thrown as it is", async () => {
    const read = await readThenFallBehind()
    cluster.inject("getMultipleAccounts", { error: { code: -32602, message: "Invalid param" } })

    await expect(readAccounts(cluster.client(), read, [OWNER], { encoding: "base64" })).rejects.toBeInstanceOf(
      RpcRefusal,
    )
    expect(cluster.requestsOf("getMultipleAccounts")).toHaveLength(1)
    expect(sleeps).toEqual([])
  })
})

describe("tokenAccountsByOwner", () => {
  test("lists the accounts under each token program, with their facts and the decimals of the mint", async () => {
    cluster.addMint(MINT, { decimals: 6 }).addMint(MINT_2022, { decimals: 9, program: TOKEN_2022_PROGRAM })
    const classic = cluster.addAssociatedTokenAccount(OWNER, MINT, { amount: 1_500_000n, delegate: testAddress(5) })
    const modern = cluster.addAssociatedTokenAccount(OWNER, MINT_2022, {
      amount: 2n,
      state: "frozen",
      extensions: [{ extension: "immutableOwner" }],
    })
    cluster.addAssociatedTokenAccount(testAddress(6), MINT, { amount: 99n })
    const read = newRead()

    const classicList = await tokenAccountsByOwner(cluster.client(), read, OWNER, TOKEN_PROGRAM)
    const modernList = await tokenAccountsByOwner(cluster.client(), read, OWNER, TOKEN_2022_PROGRAM)

    expect(classicList).toEqual([
      {
        address: classic,
        mint: MINT,
        owner: OWNER,
        amount: 1_500_000n,
        decimals: 6,
        delegate: testAddress(5),
        delegatedAmount: 0n,
        state: "initialized",
        extensions: [],
      },
    ])
    expect(modernList).toEqual([
      {
        address: modern,
        mint: MINT_2022,
        owner: OWNER,
        amount: 2n,
        decimals: 9,
        delegate: null,
        delegatedAmount: 0n,
        state: "frozen",
        extensions: [{ name: "immutableOwner", state: {} }],
      },
    ])
    expect(cluster.requestsOf("getTokenAccountsByOwner")).toEqual([
      [OWNER, { programId: TOKEN_PROGRAM }, { commitment: "confirmed", encoding: "jsonParsed" }],
      [
        OWNER,
        { programId: TOKEN_2022_PROGRAM },
        { commitment: "confirmed", encoding: "jsonParsed", minContextSlot: Number(START_SLOT) },
      ],
    ])
  })

  test("an owner with none gets an empty list", async () => {
    expect(await tokenAccountsByOwner(cluster.client(), newRead(), OWNER, TOKEN_PROGRAM)).toEqual([])
  })
})

describe("balanceAt and slotSummary", () => {
  test("a balance is read at the read's slot, 0 for an address with no account", async () => {
    cluster.setBalance(OWNER, 123n)
    const read = newRead()

    expect(await balanceAt(cluster.client(), read, OWNER)).toBe(123n)
    expect(await balanceAt(cluster.client(), read, testAddress(9))).toBe(0n)
    expect(configsOf("getBalance").map((config) => config.minContextSlot)).toEqual([undefined, Number(START_SLOT)])
  })

  test("a read with no answer has no slot to name", () => {
    expect(() => slotSummary(newRead())).toThrow(expect.objectContaining({ code: "internal_error" }))
  })
})
