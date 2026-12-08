import { afterEach, describe, expect, test } from "bun:test"
import { RpcRefusal } from "../rpc/client"
import { SIGNATURE_BYTES } from "./message"
import { instruction, landedTransaction, signatureText } from "./read.transaction.fixtures"
import { cleanRigs, BOB, makeRig, MAIN_ADDRESS, solArgs } from "./send.testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { NODE_ERROR_CODES } from "./testing.cluster.answers"

afterEach(cleanRigs)

type Block = { transactions: { transaction: { signatures: string[] } }[]; blockHeight: number; parentSlot: number }

async function codeOf(call: Promise<unknown>): Promise<number | undefined> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  return error instanceof RpcRefusal ? error.rpc.code : undefined
}

const BLOCK_CONFIG = { encoding: "json", transactionDetails: "full", rewards: true, maxSupportedTransactionVersion: 1 }

describe("the transactions a fake cluster holds", () => {
  test("keeps what each transaction that lands did: its message and the balances before and after", async () => {
    const rig = makeRig()
    const { signature } = await rig.run(solArgs())

    const record = await rig.fake.client().call<{
      slot: number
      meta: { fee: number; err: unknown; preBalances: number[]; postBalances: number[] }
      transaction: { message: { accountKeys: string[] } }
    }>("getTransaction", [signature, { encoding: "json" }])

    const keys = record.transaction.message.accountKeys
    expect(keys[0]).toBe(MAIN_ADDRESS)
    expect(record.slot).toBe(Number(rig.fake.slot))
    expect(record.meta.err).toBeNull()
    const change = (address: string) => {
      const index = keys.indexOf(address)
      return record.meta.postBalances[index] - record.meta.preBalances[index]
    }
    expect(change(BOB)).toBe(1_000_000_000)
    expect(change(MAIN_ADDRESS)).toBe(-1_000_000_000 - record.meta.fee)
  })

  test("answers null for a signature that never landed", async () => {
    const result = await new FakeSolanaCluster().client().call("getTransaction", [signatureText(1), {}])

    expect(result).toBeNull()
  })

  test("gives the transactions of a slot in a block, in the order they were added", async () => {
    const cluster = new FakeSolanaCluster()
    const first = landedTransaction({
      signature: signatureText(1),
      keys: [MAIN_ADDRESS],
      instructions: [instruction(0, [])],
    })
    const second = landedTransaction({ signature: signatureText(2), keys: [MAIN_ADDRESS], instructions: [] })
    cluster.addTransaction(first).addTransaction(second)

    const block = await cluster.client().call<Block>("getBlock", [Number(first.slot), BLOCK_CONFIG])

    expect(block.transactions.map(({ transaction }) => transaction.signatures[0])).toEqual([
      signatureText(1),
      signatureText(2),
    ])
    expect(block.parentSlot).toBe(Number(first.slot) - 1)
    expect(block.blockHeight).toBe(Number(first.slot) - 1000)
  })

  test("refuses a transaction or a block holding a version above the one asked for, as a node does", async () => {
    const cluster = new FakeSolanaCluster()
    const v0 = landedTransaction({ signature: signatureText(1), keys: [MAIN_ADDRESS], instructions: [], version: "0" })
    const v1 = landedTransaction({ signature: signatureText(2), keys: [MAIN_ADDRESS], instructions: [], version: "1" })
    cluster.addTransaction(v0).addTransaction(v1)
    const client = cluster.client()
    const transaction = (init: typeof v0, config: object) => client.call("getTransaction", [init.signature, config])
    const block = (config: object) => client.call("getBlock", [Number(v1.slot), { ...BLOCK_CONFIG, ...config }])
    const unversioned = { encoding: "json" }

    for (const config of [{ maxSupportedTransactionVersion: 0 }, {}]) {
      expect(await codeOf(transaction(v1, { ...unversioned, ...config }))).toBe(NODE_ERROR_CODES.unsupportedVersion)
      expect(await codeOf(block({ maxSupportedTransactionVersion: undefined, ...config }))).toBe(
        NODE_ERROR_CODES.unsupportedVersion,
      )
    }
    expect(await codeOf(transaction(v0, unversioned))).toBe(NODE_ERROR_CODES.unsupportedVersion)
    await expect(transaction(v1, unversioned)).rejects.toMatchObject({
      message: expect.stringContaining("Transaction version (1) is not supported"),
    })
    expect(await transaction(v0, { ...unversioned, maxSupportedTransactionVersion: 0 })).toMatchObject({ version: 0 })
    expect(await transaction(v1, { ...unversioned, maxSupportedTransactionVersion: 1 })).toBeObject()
    expect(await block({ maxSupportedTransactionVersion: 1 })).toBeObject()
  })

  test("records a version 1 message with its configuration, unset fields null, and no lookup tables", async () => {
    const cluster = new FakeSolanaCluster()
    const init = landedTransaction({
      signature: signatureText(3),
      keys: [MAIN_ADDRESS],
      instructions: [],
      version: "1",
      config: { priorityFee: 101n, computeUnitLimit: 101 },
    })
    cluster.addTransaction(init)

    const record = await cluster
      .client()
      .call<{ version: number; transaction: { message: Record<string, unknown> } }>("getTransaction", [
        init.signature,
        { encoding: "json", maxSupportedTransactionVersion: 1 },
      ])

    expect(record.version).toBe(1)
    expect(record.transaction.message.transactionConfig).toEqual({
      priorityFee: 101,
      computeUnitLimit: 101,
      loadedAccountsDataSizeLimit: null,
      heapSize: null,
    })
    expect(record.transaction.message).not.toHaveProperty("addressTableLookups")
  })

  test("refuses a slot that was skipped, one not reached yet and one cleaned up, as a node does", async () => {
    const cluster = new FakeSolanaCluster().skipSlot(1995n).pruneBefore(1500n)
    const block = (slot: number) => cluster.client().call("getBlock", [slot, BLOCK_CONFIG])

    expect(await codeOf(block(1995))).toBe(NODE_ERROR_CODES.slotSkipped)
    expect(await codeOf(block(5000))).toBe(NODE_ERROR_CODES.blockNotAvailable)
    expect(await codeOf(block(1400))).toBe(NODE_ERROR_CODES.blockCleanedUp)
    expect(await codeOf(cluster.client().call("getBlock", [1990, { encoding: "base64" }]))).toBe(
      NODE_ERROR_CODES.invalidParams,
    )
  })
})

describe("the fees a fake cluster answers", () => {
  test("prices a message at 5000 lamports a signature while it takes its blockhash, and at none after", async () => {
    const rig = makeRig()
    await rig.run(solArgs())
    const [raw] = rig.fake.requestsOf("sendTransaction")[0] as [string]
    const message = Buffer.from(raw, "base64")
      .subarray(1 + SIGNATURE_BYTES)
      .toString("base64")
    const client = rig.fake.client()
    const feeOf = async () => (await client.call<{ value: number | null }>("getFeeForMessage", [message])).value

    expect(await feeOf()).toBe(5000)
    rig.fake.advance(200)
    expect(await feeOf()).toBeNull()
  })

  test("answers the prices of an account that has its own, and the cluster's for any other", async () => {
    const cluster = new FakeSolanaCluster()
    cluster.priorityFees = [3n, 2n]
    cluster.accountPriorityFees.set(MAIN_ADDRESS, [10n, 0n, 5n])
    const client = cluster.client()
    const fees = (accounts: string[]) =>
      client.call<{ slot: number; prioritizationFee: number }[]>("getRecentPrioritizationFees", [accounts])

    expect((await fees([MAIN_ADDRESS])).map(({ prioritizationFee }) => prioritizationFee)).toEqual([10, 0, 5])
    expect((await fees([BOB])).map(({ prioritizationFee }) => prioritizationFee)).toEqual([3, 2])
    expect((await fees([])).map(({ slot }) => slot)).toEqual([2000, 1999])
  })
})
