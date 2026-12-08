import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { idlCache } from "./idl.cache"
import { setComputeUnitLimit, setComputeUnitPrice } from "./instructions"
import {
  instruction,
  landedTransaction,
  LANDED_SLOT,
  PAYER,
  signatureText,
  transactionOf,
  type LandedParts,
} from "./read.transaction.fixtures"
import { FakeSolanaCluster } from "./testing.cluster"
import { recordJson } from "./testing.cluster.history"

const COMPUTE_BUDGET = SOLANA_PROGRAMS.computeBudgetProgram

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
})

/** A version 1 transaction that signs and pays alone, with `parts` over it. */
function addVersion1(fill: number, parts: Partial<LandedParts> = {}): string {
  const signature = signatureText(fill)
  cluster.addTransaction(landedTransaction({ signature, keys: [PAYER], instructions: [], version: "1", ...parts }))
  return signature
}

describe("a version 1 transaction that landed", () => {
  test("reads its compute budget from its own configuration, the priority fee a total in lamports", async () => {
    const signature = addVersion1(1, {
      config: { priorityFee: 101n, computeUnitLimit: 101, loadedAccountsDataSizeLimit: 1_048_576 },
      meta: { fee: 5101n, preBalances: [1_000_000n], postBalances: [1_000_000n] },
    })

    const transaction = await transactionOf(cluster, signature)

    expect(transaction).toMatchObject({
      version: "1",
      fee: "0.000005101 SOL",
      compute_budget: {
        unit_limit: 101,
        unit_price_micro_lamports: null,
        priority_fee_lamports: "101",
        heap_bytes: null,
        loaded_accounts_data_bytes: 1_048_576,
      },
      not_read: [],
    })
  })

  test("has no compute budget when its configuration sets nothing", async () => {
    const transaction = await transactionOf(cluster, addVersion1(2))

    expect(transaction).toMatchObject({ version: "1", compute_budget: null, not_read: [] })
  })

  test("keeps the budget of its configuration beside Compute Budget instructions, which it decodes and says are ignored", async () => {
    const signature = addVersion1(3, {
      keys: [PAYER, COMPUTE_BUDGET],
      readonlyUnsigned: 1,
      config: { computeUnitLimit: 7 },
      instructions: [
        instruction(1, [], setComputeUnitLimit(200_000).data),
        instruction(1, [], setComputeUnitPrice(1500n).data),
      ],
    })

    const { compute_budget, instructions, not_read } = await transactionOf(cluster, signature)

    expect(compute_budget).toMatchObject({
      unit_limit: 7,
      unit_price_micro_lamports: null,
      priority_fee_lamports: null,
    })
    expect(instructions?.map(({ name }) => name)).toEqual(["SetComputeUnitLimit", "SetComputeUnitPrice"])
    expect(not_read).toEqual([
      "A version 1 message takes its compute budget from its own configuration: its Compute Budget instructions are ignored.",
    ])
  })

  test("is not read when the record carries no configuration, never read as a budget of nothing", async () => {
    const init = landedTransaction({ signature: signatureText(4), keys: [PAYER], instructions: [], version: "1" })
    const { transaction, ...record } = recordJson(init)
    const { transactionConfig: _unset, ...message } = (transaction as { message: Record<string, unknown> }).message
    cluster.inject("getTransaction", {
      result: {
        slot: Number(LANDED_SLOT),
        blockTime: null,
        ...record,
        transaction: { ...(transaction as object), message },
      },
    })
    cluster.addTransaction(init)

    const result = await transactionOf(cluster, init.signature)

    expect(result.fee).toBeUndefined()
    expect(result.not_read).toEqual([expect.stringContaining("a version 1 transaction with its configuration")])
  })
})
