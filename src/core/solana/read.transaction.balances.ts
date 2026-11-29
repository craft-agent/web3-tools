import type { SolanaChain } from "../chains/solana"
import { signedAmount, signedSolText } from "./read.format"
import type { RawMeta, RawTokenBalance } from "./read.transaction.raw"
import { MAX_BALANCE_CHANGES, type TransactionDetail } from "./read.transaction.schema"

const FEE_NOTE = "The fee payer's SOL change includes the fee it paid."

type BalanceChanges = TransactionDetail["balance_changes"]

function byAccount(balances: readonly RawTokenBalance[] | null | undefined): Map<number, RawTokenBalance> {
  return new Map((balances ?? []).map((balance) => [balance.accountIndex, balance]))
}

/** The accounts whose SOL changed, in account order, with the signed change in lamports. */
export function solDeltas(keys: readonly string[], meta: RawMeta): { address: string; change: bigint }[] {
  return keys.flatMap((address, index) => {
    const change = BigInt(meta.postBalances[index]) - BigInt(meta.preBalances[index])
    return change === 0n ? [] : [{ address, change }]
  })
}

/** One token account whose balance changed in a transaction: who owns it, the mint and the signed change in the mint's smallest unit. */
export type TokenDelta = { account: string; owner: string | null; mint: string; change: bigint; decimals: number }

/** The token accounts whose balance changed, in account order: an account that appears only before or only after counts from or to 0. */
export function tokenDeltas(keys: readonly string[], meta: RawMeta): TokenDelta[] {
  const before = byAccount(meta.preTokenBalances)
  const after = byAccount(meta.postTokenBalances)
  const indexes = [...new Set([...before.keys(), ...after.keys()])].sort((a, b) => a - b)
  return indexes.flatMap((index) => {
    const pre = before.get(index)
    const post = after.get(index)
    const known = post ?? pre
    if (known === undefined) return []
    const change = BigInt(post?.uiTokenAmount.amount ?? "0") - BigInt(pre?.uiTokenAmount.amount ?? "0")
    if (change === 0n) return []
    const { decimals } = known.uiTokenAmount
    return [{ account: keys[index], owner: post?.owner ?? pre?.owner ?? null, mint: known.mint, change, decimals }]
  })
}

function solChanges(chain: SolanaChain, keys: readonly string[], meta: RawMeta): BalanceChanges["sol"] {
  return solDeltas(keys, meta).map(({ address, change }) => ({ address, change: signedSolText(chain, change) }))
}

function tokenChanges(keys: readonly string[], meta: RawMeta): BalanceChanges["tokens"] {
  return tokenDeltas(keys, meta).map(({ account, owner, mint, change, decimals }) => ({
    account,
    owner,
    mint,
    change: signedAmount(change, decimals),
    decimals,
  }))
}

/**
 * What the transaction changed: the SOL of each account whose balance moved (from `preBalances` and `postBalances`, so
 * the fee payer's change includes its fee) and the tokens of each token account whose balance moved, each list cut
 * to {@link MAX_BALANCE_CHANGES} with the rest counted. `keys` is every account of the transaction in index order,
 * and every index of `meta` must be one of them.
 */
export function balanceChanges(chain: SolanaChain, keys: readonly string[], meta: RawMeta): BalanceChanges {
  const sol = solChanges(chain, keys, meta)
  const tokens = tokenChanges(keys, meta)
  return {
    sol: sol.slice(0, MAX_BALANCE_CHANGES),
    sol_omitted: Math.max(sol.length - MAX_BALANCE_CHANGES, 0),
    tokens: tokens.slice(0, MAX_BALANCE_CHANGES),
    tokens_omitted: Math.max(tokens.length - MAX_BALANCE_CHANGES, 0),
    note: FEE_NOTE,
  }
}
