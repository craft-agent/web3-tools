import { z } from "zod"
import type { JsonRpcClient } from "../rpc/client"
import { COMMITMENT, MAX_TRANSACTION_VERSION, readAnswer, wholeNumber } from "./reads"

/** `getTransaction`'s config: JSON, versioned transactions included (up to {@link MAX_TRANSACTION_VERSION}), at `confirmed`. */
const TRANSACTION_CONFIG = {
  encoding: "json",
  maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
  ...COMMITMENT,
} as const

const instructionSchema = z.object({
  programIdIndex: wholeNumber,
  accounts: z.array(wholeNumber),
  /** base58, as the `json` encoding writes it. */
  data: z.string(),
})

const tokenBalanceSchema = z.object({
  accountIndex: wholeNumber,
  mint: z.string(),
  owner: z.string().optional(),
  uiTokenAmount: z.object({ amount: z.string().regex(/^\d{1,40}$/), decimals: wholeNumber }),
})

const metaSchema = z.object({
  err: z.unknown().nullish(),
  fee: wholeNumber,
  preBalances: z.array(wholeNumber),
  postBalances: z.array(wholeNumber),
  preTokenBalances: z.array(tokenBalanceSchema).nullish(),
  postTokenBalances: z.array(tokenBalanceSchema).nullish(),
  innerInstructions: z.array(z.object({ index: wholeNumber, instructions: z.array(instructionSchema) })).nullish(),
  logMessages: z.array(z.string()).nullish(),
  computeUnitsConsumed: wholeNumber.nullish(),
  loadedAddresses: z.object({ writable: z.array(z.string()), readonly: z.array(z.string()) }).nullish(),
})

/** A transaction as `getTransaction` answers it in `json`, and as each entry of Helius's `getTransactionsForAddress` does in full. */
export const rawTransactionSchema = z.object({
  slot: wholeNumber,
  blockTime: wholeNumber.nullish(),
  version: z.union([z.literal("legacy"), wholeNumber]).optional(),
  transaction: z.object({
    signatures: z.array(z.string()),
    message: z.object({
      accountKeys: z.array(z.string()),
      header: z.object({
        numRequiredSignatures: wholeNumber,
        numReadonlySignedAccounts: wholeNumber,
        numReadonlyUnsignedAccounts: wholeNumber,
      }),
      recentBlockhash: z.string(),
      instructions: z.array(instructionSchema),
      /** A version 1 message's own compute budget; each field it does not set is `null`. Absent from a legacy or v0 message. */
      transactionConfig: z
        .object({
          priorityFee: wholeNumber.nullish(),
          computeUnitLimit: wholeNumber.nullish(),
          loadedAccountsDataSizeLimit: wholeNumber.nullish(),
          heapSize: wholeNumber.nullish(),
        })
        .nullish(),
    }),
  }),
  meta: metaSchema.nullable(),
})

const answerSchema = rawTransactionSchema.nullable()

/** A transaction as `getTransaction` answers it in `json`. */
export type RawTransaction = z.output<typeof rawTransactionSchema>

/** An instruction of it, outer or inner: its program and accounts by index into the transaction's accounts, and its data. */
export type JsonInstruction = z.output<typeof instructionSchema>

/** What a transaction recorded of how it ran. */
export type RawMeta = z.output<typeof metaSchema>

/** One token balance of a transaction, before or after it. */
export type RawTokenBalance = z.output<typeof tokenBalanceSchema>

/** The transaction `signature` with its message and what it recorded of its run, or `null` when the cluster does not hold it. */
export function fetchTransaction(client: JsonRpcClient, signature: string): Promise<RawTransaction | null> {
  return readAnswer(client, "getTransaction", [signature, TRANSACTION_CONFIG], answerSchema, "a transaction")
}
