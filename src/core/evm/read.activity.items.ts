import { formatAmount } from "../amount"
import type { ActivityItem } from "./read.activity.schema"

/** How an item moves relative to the address the read is about. */
export function directionOf(owner: string, from: string | null, to: string | null): ActivityItem["direction"] {
  const sent = from === owner
  const received = to === owner
  if (sent && received) return "self"
  return sent ? "out" : "in"
}

/** An amount of `raw` smallest units, with `decimals` applied where they are known. */
export function amountOf(raw: bigint, decimals: number | null): NonNullable<ActivityItem["amount"]> {
  return { raw: String(raw), decimals, formatted: decimals === null ? null : formatAmount(raw, decimals) }
}

/**
 * Whether an item is what address poisoning sends: a token transfer of nothing into the address from someone else,
 * which exists only to put a look-alike address in the history. A zero amount of the native coin is not one.
 */
export function isPoisoning(item: ActivityItem): boolean {
  const isToken = item.category === "erc20" || item.category === "erc1155"
  return isToken && item.direction === "in" && item.amount?.raw === "0"
}
