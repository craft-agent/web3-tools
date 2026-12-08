import { base58 } from "@scure/base"
import { invoke } from "../tool"
import { hashOf, signatureOf } from "./message.decode.fixtures"
import type { MessageInstruction } from "./message.decode"
import { defineSolanaRead } from "./read"
import { CTX } from "./read.decode.fixtures"
import type { transactionSchema } from "./read.transaction"
import type { TransactionDetail } from "./read.transaction.schema"
import { testAddress } from "./testing"
import type { FakeLandedMessage, FakeSolanaCluster, FakeTransactionInit, FakeTransactionMeta } from "./testing.cluster"
import type { z } from "zod"

/** The wallet that signs and pays in the transactions of these tests. */
export const PAYER = testAddress(1)

/** The slot the transactions of these tests landed in. */
export const LANDED_SLOT = 1990n

/** The base58 of the signature of 64 bytes of `fill`: each fill is a transaction of its own. */
export function signatureText(fill: number): string {
  return base58.encode(signatureOf(fill))
}

/** One instruction: the program and accounts by index, and its data. */
export function instruction(
  programIndex: number,
  accountIndexes: number[],
  data: Uint8Array = new Uint8Array(),
): MessageInstruction {
  return { programIndex, accountIndexes, data }
}

/** What a landed transaction is made of in these tests: its signature, accounts, instructions and what it recorded. */
export type LandedParts = {
  signature: string
  /** The accounts the message lists itself, the payer first. */
  keys: readonly string[]
  /** How many of the last `keys` are read only; none by default. */
  readonlyUnsigned?: number
  version?: FakeLandedMessage["version"]
  /** A version 1 message's own configuration; see {@link FakeLandedMessage}. */
  config?: FakeLandedMessage["config"]
  instructions: readonly MessageInstruction[]
  /** Replaces what the transaction records: by default a fee of 5000, no change of balance and 150 compute units. */
  meta?: Partial<FakeTransactionMeta>
}

/** A transaction that landed in {@link LANDED_SLOT}, signed by the first of its keys alone. */
export function landedTransaction(parts: LandedParts): FakeTransactionInit {
  const { signature, keys, version = "legacy", config, instructions, meta } = parts
  const loaded = meta?.loadedAddresses
  const count = keys.length + (loaded?.writable.length ?? 0) + (loaded?.readonly.length ?? 0)
  const balances = Array.from({ length: count }, () => 1_000_000n)
  return {
    signature,
    slot: LANDED_SLOT,
    message: {
      version,
      config,
      header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: parts.readonlyUnsigned ?? 0 },
      staticKeys: keys,
      recentBlockhash: hashOf(4),
      instructions,
    },
    meta: { fee: 5000n, preBalances: balances, postBalances: balances, computeUnitsConsumed: 150, ...meta },
  }
}

/** The `transaction` result of a landed transaction whose record was read: every field of it is there. */
export type LandedResult = z.output<typeof transactionSchema> & TransactionDetail

/** The same as {@link transactionOf}, for a transaction whose record is read: a result without it is an error. */
export async function landedOf(cluster: FakeSolanaCluster, signature: string): Promise<LandedResult> {
  const transaction = await transactionOf(cluster, signature)
  if (transaction.fee === undefined) throw new Error(`the record of ${signature} was not read: ${transaction.not_read}`)
  return transaction as LandedResult
}

/** The `transaction` result of the read of `signature` on the fake cluster. */
export async function transactionOf(
  cluster: FakeSolanaCluster,
  signature: string,
): Promise<z.output<typeof transactionSchema>> {
  const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })
  const { transaction } = await invoke(tool, { method: "transaction", chain: "solana", signature }, CTX)
  if (transaction === undefined) throw new Error("the call returned no transaction")
  return transaction
}
