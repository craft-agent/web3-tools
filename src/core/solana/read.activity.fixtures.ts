import { utf8ToBytes } from "@noble/hashes/utils.js"
import { SOLANA_PROGRAMS } from "../chains/solana"
import type { MessageInstruction } from "./message.decode"
import { instruction, landedTransaction, signatureText } from "./read.transaction.fixtures"
import { OWNER, STABLE } from "./read.holdings.fixtures"
import { testAddress } from "./testing"
import type { FakeLandedMessage, FakeSolanaCluster, FakeTransactionInit, FakeTransactionMeta } from "./testing.cluster"

/** The wallet the activity tests are about is `OWNER`; these are the others in its transactions. */
export const COUNTERPARTY = testAddress(2)
export const OWNER_TOKEN_ACCOUNT = testAddress(80)
export const UNKNOWN_PROGRAM = testAddress(81)

/** The accounts of the transactions below, in the order their instructions index them. */
const KEYS = [
  OWNER,
  COUNTERPARTY,
  SOLANA_PROGRAMS.systemProgram,
  OWNER_TOKEN_ACCOUNT,
  SOLANA_PROGRAMS.tokenProgram,
  SOLANA_PROGRAMS.memoProgram,
  UNKNOWN_PROGRAM,
]

const SYSTEM = 2
const TOKEN = 4
const MEMO = 5
const UNKNOWN = 6

export const FEE = 5000n
const BALANCE = 10n * 1_000_000_000n

/** What a transaction of these tests may vary: the slot, the memo, the programs it calls, its change and its error. */
export type SentOptions = {
  slot?: bigint
  /** Memo instruction texts, in order. */
  memos?: string[]
  /** Whether it calls the Token program and the unknown program too. */
  more?: boolean
  /** The lamports `OWNER` sends; none by default. */
  lamports?: bigint
  /** The change of `OWNER`'s balance of STABLE in its token account, in the mint's smallest unit; none by default. */
  tokens?: bigint
  err?: unknown
  /** The message's version; legacy by default. */
  version?: FakeLandedMessage["version"]
}

/** A transaction `OWNER` signs and pays: it sends `lamports` to `COUNTERPARTY`, changes its STABLE balance by `tokens`, and carries the memos. */
export function sentBy(index: number, options: SentOptions = {}): FakeTransactionInit {
  const { slot = 1990n, memos = [], more = false, lamports = 0n, tokens = 0n, err, version } = options
  const instructions: MessageInstruction[] = [
    instruction(SYSTEM, [0, 1]),
    ...(more ? [instruction(TOKEN, [3]), instruction(UNKNOWN, [])] : []),
    ...memos.map((text) => instruction(MEMO, [], utf8ToBytes(text))),
  ]
  const meta: Partial<FakeTransactionMeta> = {
    fee: FEE,
    err,
    preBalances: [BALANCE, 0n, 1n, 2_039_280n, 1n, 1n, 1n],
    postBalances: [BALANCE - lamports - FEE, lamports, 1n, 2_039_280n, 1n, 1n, 1n],
    preTokenBalances: [{ accountIndex: 3, mint: STABLE, owner: OWNER, amount: 1_000_000n, decimals: 6 }],
    postTokenBalances: [{ accountIndex: 3, mint: STABLE, owner: OWNER, amount: 1_000_000n + tokens, decimals: 6 }],
  }
  return {
    ...landedTransaction({ signature: signatureText(index), keys: KEYS, instructions, meta, version }),
    slot,
  }
}

/** A transaction `COUNTERPARTY` signs and pays that sends `lamports` to `OWNER`, which does not sign. */
export function sentTo(index: number, lamports: bigint, slot = 1990n): FakeTransactionInit {
  const keys = [COUNTERPARTY, OWNER, SOLANA_PROGRAMS.systemProgram]
  const meta: Partial<FakeTransactionMeta> = {
    fee: FEE,
    preBalances: [BALANCE, 0n, 1n],
    postBalances: [BALANCE - lamports - FEE, lamports, 1n],
  }
  return {
    ...landedTransaction({ signature: signatureText(index), keys, instructions: [instruction(2, [0, 1])], meta }),
    slot,
  }
}

/**
 * A transaction that only changes the STABLE balance of `OWNER`'s token account by `tokens`: it never names `OWNER`, so
 * the cluster's list of signatures for `OWNER` leaves it out, and Helius's lists it.
 */
export function tokensTo(index: number, tokens: bigint, slot = 1990n): FakeTransactionInit {
  const keys = [COUNTERPARTY, OWNER_TOKEN_ACCOUNT, SOLANA_PROGRAMS.tokenProgram]
  const meta: Partial<FakeTransactionMeta> = {
    fee: FEE,
    preBalances: [BALANCE, 1n, 1n],
    postBalances: [BALANCE - FEE, 1n, 1n],
    preTokenBalances: [{ accountIndex: 1, mint: STABLE, owner: OWNER, amount: 0n, decimals: 6 }],
    postTokenBalances: [{ accountIndex: 1, mint: STABLE, owner: OWNER, amount: tokens, decimals: 6 }],
  }
  return {
    ...landedTransaction({ signature: signatureText(index), keys, instructions: [instruction(2, [0, 1])], meta }),
    slot,
  }
}

/** Adds `count` transactions of `OWNER`, numbered from 1 and each a slot after the one before. */
export function addHistory(cluster: FakeSolanaCluster, count: number, options: SentOptions = {}): string[] {
  const signatures: string[] = []
  for (let index = 1; index <= count; index++) {
    cluster.addTransaction(sentBy(index, { ...options, slot: 1000n + BigInt(index) }))
    signatures.push(signatureText(index))
  }
  return signatures
}
