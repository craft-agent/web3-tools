import type { RunResult } from "./testing.cluster.exec"
import type { FakeTokenBalance, FakeTransactionInit } from "./testing.cluster.history"
import type { FakeAccounts } from "./testing.cluster.state"
import type { FakeSolanaTx } from "./testing.cluster.tx"

/** The token balances of the token accounts among `keys`, by their index in it. */
function tokenBalances(keys: readonly string[], accounts: FakeAccounts): FakeTokenBalance[] {
  return keys.flatMap((address, accountIndex) => {
    const entry = accounts.get(address)
    if (entry?.kind !== "token") return []
    const mint = accounts.get(entry.mint)
    const decimals = mint?.kind === "mint" ? mint.decimals : 0
    return [{ accountIndex, mint: entry.mint, owner: entry.holder, amount: entry.amount, decimals }]
  })
}

/**
 * What a transaction the fake landed in `slot` records of itself: its message, as a legacy one with the accounts in the
 * order the message lists them, and the balances of those accounts (SOL and tokens) `before` it ran and in the
 * `result`, its fee, error, log and compute units. It has no inner instructions: the fake runs none.
 */
export function landedFrom(
  tx: FakeSolanaTx,
  result: RunResult,
  before: FakeAccounts,
  slot: bigint,
): FakeTransactionInit {
  const { keys, message, messageBytes } = tx
  const [requiredSignatures, readonlySigned, readonlyUnsigned] = messageBytes
  const lamportsOf = (accounts: FakeAccounts) => keys.map((address) => accounts.get(address)?.lamports ?? 0n)
  return {
    signature: tx.signature,
    slot,
    message: {
      header: { requiredSignatures, readonlySigned, readonlyUnsigned },
      staticKeys: keys,
      recentBlockhash: message.recentBlockhash,
      instructions: message.instructions.map(({ programId, accounts, data }) => ({
        programIndex: keys.indexOf(programId),
        accountIndexes: accounts.map(({ address }) => keys.indexOf(address)),
        data,
      })),
    },
    meta: {
      fee: result.fee,
      err: result.err,
      preBalances: lamportsOf(before),
      postBalances: lamportsOf(result.accounts),
      preTokenBalances: tokenBalances(keys, before),
      postTokenBalances: tokenBalances(keys, result.accounts),
      logMessages: result.logs,
      computeUnitsConsumed: result.unitsConsumed,
    },
  }
}
