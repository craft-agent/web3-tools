import { formatAmount } from "../amount"
import type { SolanaChain } from "../chains/solana"

/** `lamports` in the cluster's native coin, as an exact decimal string and its symbol: `1.5 SOL`. */
export function solText(chain: SolanaChain, lamports: bigint): string {
  return `${formatAmount(lamports, chain.native.decimals)} ${chain.native.symbol}`
}

/** A change of `lamports` in the native coin, with its sign: `+1.5 SOL`, `-0.000005 SOL`. */
export function signedSolText(chain: SolanaChain, lamports: bigint): string {
  return `${lamports < 0n ? "" : "+"}${solText(chain, lamports)}`
}

/** A change of `units` of a token of `decimals`, as a signed decimal string: `+5`, `-0.25`. */
export function signedAmount(units: bigint, decimals: number): string {
  return `${units < 0n ? "" : "+"}${formatAmount(units, decimals)}`
}
