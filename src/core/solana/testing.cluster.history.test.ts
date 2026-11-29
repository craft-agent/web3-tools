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

const BLOCK_CONFIG = { encoding: "json", transactionDetails: "full", rewards: true, maxSupportedTransactionVersion: 0 }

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
