import { isPlainObject } from "../rpc/mask"
import { addressOrNull } from "./abi.sources.types"
import { TX_TYPE_NAMES, txTypeName, type TxTypeName } from "./read.format"

/** How many addresses `most_called` lists. */
const MOST_CALLED = 5

/** What a block's transactions add up to, without their receipts. */
export type BlockStats = {
  byType: Record<TxTypeName, number>
  creations: number
  mostCalled: { address: string; calls: number }[]
}

/**
 * The transactions of a block by type, how many create a contract and the addresses most are sent to (ties by
 * address). `undefined` when an item is not a transaction object or its `to` is neither `null` (a creation) nor an
 * address.
 */
export function transactionStats(transactions: readonly unknown[]): BlockStats | undefined {
  const byType = Object.fromEntries(TX_TYPE_NAMES.map((type) => [type, 0])) as Record<TxTypeName, number>
  const calls = new Map<string, number>()
  let creations = 0
  for (const transaction of transactions) {
    if (!isPlainObject(transaction)) return undefined
    byType[txTypeName(transaction.type)] += 1
    if (transaction.to === null) {
      creations += 1
      continue
    }
    const to = addressOrNull(transaction.to)
    if (to === null) return undefined
    const key = to.toLowerCase()
    calls.set(key, (calls.get(key) ?? 0) + 1)
  }
  const mostCalled = [...calls]
    .sort(([addressA, countA], [addressB, countB]) => countB - countA || (addressA < addressB ? -1 : 1))
    .slice(0, MOST_CALLED)
    .map(([address, count]) => ({ address: addressOrNull(address) as string, calls: count }))
  return { byType, creations, mostCalled }
}
