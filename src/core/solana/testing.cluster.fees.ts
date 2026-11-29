import { base64 } from "@scure/base"
import type { FakeRpcAnswer } from "../rpc/testing"
import { decodeLegacyMessage } from "./message"
import { inContext, invalidParams } from "./testing.cluster.answers"

/** What the fake charges for each signature of a message; held here so that the fake does not follow production's constant. */
const FEE_PER_SIGNATURE = 5000

/** What the cluster knows to answer fee requests: its slot, its recent prices and which blockhashes it still takes. */
export type FeeClock = {
  slot: bigint
  /** The cluster-wide prices, newest slot first. */
  priorityFees: readonly bigint[]
  /** The prices paid on one account, newest slot first; an account listed here is answered from its own prices. */
  accountPriorityFees: ReadonlyMap<string, readonly bigint[]>
  takesBlockhash: (blockhash: string) => boolean
}

/**
 * What `getRecentPrioritizationFees` answers for `[accounts]`: the cluster-wide prices, or, when any of the accounts
 * has prices of its own, the highest of those at each slot (a transaction writing all of them pays what the most
 * contended asks). The newest entry is the cluster's slot.
 */
export function prioritizationFees([accounts]: unknown[], clock: FeeClock): FakeRpcAnswer {
  const asked = Array.isArray(accounts) ? accounts.map(String) : []
  const own = asked.flatMap((address) => {
    const prices = clock.accountPriorityFees.get(address)
    return prices === undefined ? [] : [prices]
  })
  const series = own.length === 0 ? [clock.priorityFees] : own
  const length = Math.max(...series.map((prices) => prices.length))
  return {
    result: Array.from({ length }, (_, index) => ({
      slot: Number(clock.slot) - index,
      prioritizationFee: Number(series.reduce((most, prices) => (prices[index] > most ? prices[index] : most), 0n)),
    })),
  }
}

/**
 * What `getFeeForMessage` answers for `[message]`: 5000 lamports for each signature the message asks for, or `null`
 * while the cluster does not take its blockhash. The fee of the compute budget's price is not added.
 */
export function feeForMessage([message]: unknown[], clock: FeeClock): FakeRpcAnswer {
  try {
    const bytes = base64.decode(String(message))
    const { recentBlockhash } = decodeLegacyMessage(bytes)
    const fee = clock.takesBlockhash(recentBlockhash) ? FEE_PER_SIGNATURE * bytes[0] : null
    return inContext(clock.slot, fee)
  } catch {
    return invalidParams("The fake prices a base64 legacy message only.")
  }
}
