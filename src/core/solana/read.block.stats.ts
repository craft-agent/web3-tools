import { SOLANA_PROGRAMS } from "../chains/solana"
import { LAMPORTS_PER_SIGNATURE } from "./fees"
import type { RawBlockTransaction } from "./read.block.fetch"

/** How many programs `programs_called` lists. */
export const TOP_PROGRAMS = 5

/** What a block's transactions add up to. */
export type BlockStats = {
  total: number
  vote: number
  nonVote: number
  /** Non-vote transactions that landed with an error. */
  failed: number
  /** Lamports: what the transactions paid, the signatures' share of it and the rest. */
  fees: { total: bigint; base: bigint; priority: bigint }
  computeUnits: number
  /** The programs most called by the outer instructions of non-vote transactions, most first. */
  programs: { address: string; calls: number }[]
}

/** The program of each outer instruction, which is always one of the transaction's own keys. */
function programsOf({ transaction }: RawBlockTransaction): (string | undefined)[] {
  const { accountKeys, instructions } = transaction.message
  return instructions.map(({ programIdIndex }) => accountKeys[programIdIndex])
}

/** A vote transaction is one that only calls the Vote program. */
function isVote(programs: readonly (string | undefined)[]): boolean {
  return programs.length > 0 && programs.every((program) => program === SOLANA_PROGRAMS.voteProgram)
}

function topPrograms(calls: ReadonlyMap<string, number>): BlockStats["programs"] {
  return [...calls]
    .map(([address, count]) => ({ address, calls: count }))
    .sort((a, b) => b.calls - a.calls || (a.address < b.address ? -1 : 1))
    .slice(0, TOP_PROGRAMS)
}

/**
 * The counts, fees and compute units of `transactions`. A transaction is a vote when every instruction it holds calls
 * the Vote program. The base fee is 5000 lamports for each signature, so a precompile's signatures count in the
 * priority fee; the programs are counted over non-vote transactions only.
 */
export function blockStats(transactions: readonly RawBlockTransaction[]): BlockStats {
  const stats: BlockStats = {
    total: transactions.length,
    vote: 0,
    nonVote: 0,
    failed: 0,
    fees: { total: 0n, base: 0n, priority: 0n },
    computeUnits: 0,
    programs: [],
  }
  const calls = new Map<string, number>()
  for (const tx of transactions) {
    const programs = programsOf(tx)
    const { err, fee, computeUnitsConsumed } = tx.meta
    const base = LAMPORTS_PER_SIGNATURE * BigInt(tx.transaction.signatures.length)
    stats.fees.total += BigInt(fee)
    stats.fees.base += base
    stats.computeUnits += computeUnitsConsumed ?? 0
    if (isVote(programs)) {
      stats.vote++
      continue
    }
    stats.nonVote++
    if (err !== null && err !== undefined) stats.failed++
    for (const program of programs) {
      if (program !== undefined) calls.set(program, (calls.get(program) ?? 0) + 1)
    }
  }
  stats.fees.priority = stats.fees.total - stats.fees.base
  stats.programs = topPrograms(calls)
  return stats
}
