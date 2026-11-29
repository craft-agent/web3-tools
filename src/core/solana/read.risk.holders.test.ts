import { beforeEach, describe, expect, test } from "bun:test"
import { resetPriceCache } from "../prices/cache"
import {
  configOf,
  DERIVED,
  FREEZE_KEY,
  inArea,
  MINT,
  MINT_KEY,
  OTHER_KEY,
  OTHER_PROGRAM,
  setupRisk,
} from "./read.risk.fixtures"
import { testAddress } from "./testing"
import type { FakeSolanaCluster } from "./testing.cluster"

beforeEach(resetPriceCache)

const OWNERS_UNKNOWN = "who owns the largest accounts: pools, exchanges and locks hold for many owners"
const REFUSAL = { error: { code: -32601, message: "Method not found" } }
const UNHEALTHY = { error: { code: -32005, message: "Node is unhealthy" } }

/** 1000 raw units: 600 in a pool of a derived address, 300 in a key's account and 100 in a System-owned wallet's. */
function concentrated(cluster: FakeSolanaCluster): { pool: string; keyed: string; wallet: string } {
  cluster.addMint(MINT, { decimals: 2, supply: 1000n })
  cluster.setAccount(DERIVED, { owner: OTHER_PROGRAM, data: new Uint8Array(8) })
  cluster.setBalance(FREEZE_KEY, 1_000_000n)
  return {
    pool: cluster.addAssociatedTokenAccount(DERIVED, MINT, { amount: 600n }),
    keyed: cluster.addAssociatedTokenAccount(OTHER_KEY, MINT, { amount: 300n }),
    wallet: cluster.addAssociatedTokenAccount(FREEZE_KEY, MINT, { amount: 100n }),
  }
}

/** Fails the `nth` `getMultipleAccounts` of the read, counted from 1. */
function failMultipleAccounts(cluster: FakeSolanaCluster, nth: number): void {
  let reads = 0
  cluster.onRequest = (request) => {
    if (request.method === "getMultipleAccounts" && ++reads === nth) cluster.inject("getMultipleAccounts", UNHEALTHY)
  }
}

describe("risk: the largest accounts", () => {
  test("their owners, what the owners are and their shares, a medium finding when a few hold most, at one slot", async () => {
    const { cluster, risk } = setupRisk()
    const { pool, keyed, wallet } = concentrated(cluster)

    const result = await risk()

    expect(result.holders).toEqual({
      accounts: [
        {
          account: pool,
          owner: DERIVED,
          owner_kind: "pda",
          owner_program: { address: OTHER_PROGRAM, name: null },
          amount: { raw: "600", formatted: "6" },
          share_pct: 60,
        },
        {
          account: keyed,
          owner: OTHER_KEY,
          owner_kind: "key",
          owner_program: null,
          amount: { raw: "300", formatted: "3" },
          share_pct: 30,
        },
        {
          account: wallet,
          owner: FREEZE_KEY,
          owner_kind: "key",
          owner_program: null,
          amount: { raw: "100", formatted: "1" },
          share_pct: 10,
        },
      ],
      accounts_omitted: 0,
      top1_pct: 60,
      top10_pct: 100,
      supply_read_at: "2000",
    })
    expect(inArea(result, "holders")).toEqual([
      {
        severity: "medium",
        area: "holders",
        finding: "a few accounts hold most of the supply",
        evidence: { top1_pct: 60, top10_pct: 100, accounts: 3 },
        confidence: "medium",
      },
    ])
    expect(result.unknowns).toContain(OWNERS_UNKNOWN)
    const [first, ...later] = cluster.requestsOf("getTokenLargestAccounts")
    expect(later).toEqual([])
    expect(first?.[0]).toBe(MINT)
    expect(configOf(first)).toMatchObject({ minContextSlot: 2000 })
  })

  test("a supply spread over many accounts is an info finding, still with the owners lead as an unknown", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { decimals: 0, supply: 1000n })
    for (let index = 0; index < 22; index++) {
      cluster.addAssociatedTokenAccount(testAddress(400 + index), MINT, { amount: 20n })
    }

    const result = await risk()

    expect(result.holders).toMatchObject({ top1_pct: 2, top10_pct: 20, accounts_omitted: 0 })
    expect(result.holders?.accounts).toHaveLength(20)
    expect(inArea(result, "holders")).toMatchObject([{ severity: "info", confidence: "medium" }])
    expect(result.unknowns).toContain(OWNERS_UNKNOWN)
  })

  test("one account with half of the supply is medium on its own", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { decimals: 0, supply: 1000n })
    cluster.addAssociatedTokenAccount(OTHER_KEY, MINT, { amount: 500n })
    for (let index = 0; index < 10; index++)
      cluster.addAssociatedTokenAccount(testAddress(400 + index), MINT, { amount: 5n })
    expect(inArea(await risk(), "holders")).toMatchObject([{ severity: "medium", evidence: { top1_pct: 50 } }])
  })

  test("ten accounts with 80% of the supply are medium together", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { decimals: 0, supply: 1000n })
    for (let index = 0; index < 10; index++)
      cluster.addAssociatedTokenAccount(testAddress(400 + index), MINT, { amount: 80n })
    expect(inArea(await risk(), "holders")).toMatchObject([
      { severity: "medium", evidence: { top1_pct: 8, top10_pct: 80 } },
    ])
  })

  test("more accounts than the cap are counted and not listed", async () => {
    const { cluster, risk } = setupRisk()
    const { pool } = concentrated(cluster)
    const entry = { address: pool, amount: "1", decimals: 2, uiAmount: 0.01, uiAmountString: "0.01" }
    cluster.inject("getTokenLargestAccounts", {
      result: { context: { slot: 2000 }, value: Array.from({ length: 23 }, () => entry) },
    })

    const { holders } = await risk()

    expect(holders?.accounts).toHaveLength(20)
    expect(holders?.accounts_omitted).toBe(3)
  })
})

describe("risk: the largest accounts that cannot be read", () => {
  test("a node that refuses the method leaves holders null, an unknown with the reason and no finding about holders", async () => {
    const { cluster, risk } = setupRisk()
    concentrated(cluster)
    cluster.inject("getTokenLargestAccounts", REFUSAL)

    const result = await risk()

    expect(result.holders).toBeNull()
    expect(inArea(result, "holders")).toEqual([])
    expect(result.unknowns).toContainEqual(
      expect.stringMatching(
        /how concentrated the holders are: the largest token accounts were not read \(.*Method not found/,
      ),
    )
    expect(result.unknowns).toContain(OWNERS_UNKNOWN)
    expect(result.findings.length).toBeGreaterThan(0)
  })

  test("token accounts that cannot be read leave their owners null and unread, and the shares stay", async () => {
    const { cluster, risk } = setupRisk()
    concentrated(cluster)
    failMultipleAccounts(cluster, 2)

    const result = await risk()

    expect(result.holders?.accounts.map(({ owner, owner_kind }) => [owner, owner_kind])).toEqual([
      [null, "unread"],
      [null, "unread"],
      [null, "unread"],
    ])
    expect(result.holders?.top1_pct).toBe(60)
    expect(result.unknowns).toContainEqual(
      expect.stringContaining("who owns the largest token accounts: the accounts were not read"),
    )
  })

  test("owners whose accounts cannot be read are unread, and an unknown names it", async () => {
    const { cluster, risk } = setupRisk()
    concentrated(cluster)
    failMultipleAccounts(cluster, 3)

    const result = await risk()

    expect(result.holders?.accounts.map(({ owner, owner_kind }) => [owner, owner_kind])).toEqual([
      [DERIVED, "unread"],
      [OTHER_KEY, "unread"],
      [FREEZE_KEY, "unread"],
    ])
    expect(result.unknowns).toContainEqual(expect.stringContaining("what the owners of the largest token accounts are"))
  })

  test("a mint with no token account has an empty list and no finding about holders", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { mintAuthority: MINT_KEY })

    const result = await risk()

    expect(result.holders).toMatchObject({ accounts: [], top1_pct: 0, top10_pct: 0 })
    expect(inArea(result, "holders")).toEqual([])
  })
})
