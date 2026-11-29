import { base58 } from "@scure/base"
import type { SolanaChain } from "../chains/solana"
import { isoTime } from "../evm/read.format"
import { decodeKnown, MEMO_PROGRAMS, PROGRAM_NAMES } from "./decode.known"
import { memoOf } from "./read.decode"
import { MAX_PROGRAMS, MAX_TOKEN_CHANGES, type ActivityItem } from "./read.activity.schema"
import { signedSolText, solText, signedAmount } from "./read.format"
import { solDeltas, tokenDeltas } from "./read.transaction.balances"
import type { RawMeta, RawTransaction } from "./read.transaction.raw"
import { cutChars, type Cut } from "./read.text"

/** The separator of the memos of one transaction. */
const MEMO_SEPARATOR = " | "

/** A transaction as a list of signatures gives it: where it landed and how it ended, and the memo the node found. */
export type ListedTransaction = {
  signature: string
  slot: number
  blockTime?: number | null
  /** The cluster's error: `null` for success; `undefined` where the source gave no result. */
  err: unknown
  /** The memo as the node lists it (a length in brackets, then the text). */
  memo: string | null
}

type Details = Pick<
  ActivityItem,
  "fee" | "sol_change" | "token_changes" | "token_changes_omitted" | "programs" | "programs_omitted" | "signer" | "memo"
>

/** The signature of a record: its first, which is the transaction's id. */
export function signatureOf(raw: RawTransaction): string | undefined {
  return raw.transaction.signatures[0]
}

/** A record read in full, as the list of signatures would give it. */
export function listedFrom(signature: string, raw: RawTransaction): ListedTransaction {
  const { meta } = raw
  return {
    signature,
    slot: raw.slot,
    blockTime: raw.blockTime,
    err: meta === null ? undefined : (meta.err ?? null),
    memo: null,
  }
}

/** Every account of the record in the order its indexes use: its own, then those loaded from lookup tables. */
function keysOf(raw: RawTransaction, meta: RawMeta): string[] {
  const loaded = meta.loadedAddresses
  return [...raw.transaction.message.accountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])]
}

/** Whether every index of the record names an account of it, and the balances list each of them. */
function indexesAgree(raw: RawTransaction, meta: RawMeta, count: number): boolean {
  const tokens = [...(meta.preTokenBalances ?? []), ...(meta.postTokenBalances ?? [])]
  return (
    count > 0 &&
    meta.preBalances.length === count &&
    meta.postBalances.length === count &&
    raw.transaction.message.instructions.every(({ programIdIndex }) => programIdIndex < count) &&
    tokens.every(({ accountIndex }) => accountIndex < count)
  )
}

function memosOf(raw: RawTransaction, keys: readonly string[]): string[] {
  return raw.transaction.message.instructions.flatMap(({ programIdIndex, data }) => {
    const program = keys[programIdIndex] as string
    if (!MEMO_PROGRAMS.includes(program)) return []
    try {
      const memo = memoOf(decodeKnown(program, base58.decode(data)))
      return memo === undefined ? [] : [memo.text]
    } catch {
      return []
    }
  })
}

/** The token changes of the accounts `address` owns (or of `address` itself, a token account), summed by mint. */
function ownTokenChanges(address: string, keys: readonly string[], meta: RawMeta) {
  const byMint = new Map<string, { mint: string; change: bigint; decimals: number }>()
  for (const delta of tokenDeltas(keys, meta)) {
    if (delta.owner !== address && delta.account !== address) continue
    const known = byMint.get(delta.mint)
    if (known === undefined)
      byMint.set(delta.mint, { mint: delta.mint, change: delta.change, decimals: delta.decimals })
    else known.change += delta.change
  }
  return [...byMint.values()].map(({ mint, change, decimals }) => ({
    mint,
    change: signedAmount(change, decimals),
    decimals,
  }))
}

/** What the record says of the transaction for `address`; `null` when it does not agree with itself. */
function detailsOf(
  chain: SolanaChain,
  address: string,
  raw: RawTransaction,
  meta: RawMeta,
  listedMemo: string | null,
  cuts: Cut[],
): Details | null {
  const keys = keysOf(raw, meta)
  if (!indexesAgree(raw, meta, keys.length)) return null
  const { message } = raw.transaction
  const own = solDeltas(keys, meta).find((delta) => delta.address === address)?.change ?? 0n
  const tokens = ownTokenChanges(address, keys, meta)
  const programs = [
    ...new Set(
      message.instructions.map(({ programIdIndex }) => {
        const program = keys[programIdIndex] as string
        return PROGRAM_NAMES[program] ?? program
      }),
    ),
  ]
  const memos = memosOf(raw, keys)
  const memo = memos.length > 0 ? memos.join(MEMO_SEPARATOR) : listedMemo
  return {
    fee: solText(chain, BigInt(meta.fee)),
    sol_change: signedSolText(chain, own),
    token_changes: tokens.slice(0, MAX_TOKEN_CHANGES),
    token_changes_omitted: Math.max(tokens.length - MAX_TOKEN_CHANGES, 0),
    programs: programs.slice(0, MAX_PROGRAMS),
    programs_omitted: Math.max(programs.length - MAX_PROGRAMS, 0),
    signer: message.accountKeys.slice(0, message.header.numRequiredSignatures).includes(address),
    memo: memo === null ? null : cutChars(memo, "memo", cuts),
  }
}

const NO_DETAILS: Details = {
  fee: null,
  sol_change: null,
  token_changes: null,
  token_changes_omitted: 0,
  programs: null,
  programs_omitted: 0,
  signer: null,
  memo: null,
}

/**
 * One item of an `activity` result for `address`: the transaction as listed, and, from its record `raw` when there is
 * one that agrees with itself, its fee, the address's own SOL and token changes, the programs its outer instructions
 * call, its memo and whether the address signed. Without a record those are `null`, and the node's own memo stays.
 */
export function activityItem(
  chain: SolanaChain,
  address: string,
  listed: ListedTransaction,
  raw: RawTransaction | null,
): { item: ActivityItem; detailed: boolean } {
  const cuts: Cut[] = []
  const details = raw === null || raw.meta === null ? null : detailsOf(chain, address, raw, raw.meta, listed.memo, cuts)
  const { blockTime } = listed
  return {
    detailed: details !== null,
    item: {
      signature: listed.signature,
      slot: String(listed.slot),
      time: blockTime === null || blockTime === undefined ? null : isoTime(blockTime),
      status: listed.err === undefined ? "unknown" : listed.err === null ? "confirmed" : "failed",
      ...(details ?? { ...NO_DETAILS, memo: listed.memo === null ? null : cutChars(listed.memo, "memo", cuts) }),
      truncated: cuts,
    },
  }
}
