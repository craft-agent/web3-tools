import { formatAmount } from "../amount"
import type { EvmChain } from "../chains/evm"

/** A gwei is 10^9 wei. */
const GWEI_DECIMALS = 9

/** The kinds of transaction a read names, by the number a node gives: 0, 1, 2, 3 and 4; every other number is `other`. */
export const TX_TYPE_NAMES = ["legacy", "access_list", "eip1559", "blob", "set_code", "other"] as const

/** A kind of transaction, as a read names it. */
export type TxTypeName = (typeof TX_TYPE_NAMES)[number]

const QUANTITY_PATTERN = /^0x[0-9a-fA-F]+$/

/** The kind of transaction a node's `type` (a hex quantity) names; a node that gives none is taken for a legacy one. */
export function txTypeName(type: unknown): TxTypeName {
  if (type === undefined || type === null) return "legacy"
  if (typeof type !== "string" || !QUANTITY_PATTERN.test(type)) return "other"
  const number = BigInt(type)
  return number < BigInt(TX_TYPE_NAMES.length - 1) ? (TX_TYPE_NAMES[Number(number)] ?? "other") : "other"
}

/** `wei` in the chain's native coin, as an exact decimal string and its symbol: `1.5 ETH`. */
export function nativeText(chain: EvmChain, wei: bigint): string {
  return `${formatAmount(wei, chain.native.decimals)} ${chain.native.symbol}`
}

/** A change of `wei` in the chain's native coin, with its sign: `+1.5 ETH`, `-0.01 ETH`. */
export function signedNativeText(chain: EvmChain, wei: bigint): string {
  return `${wei < 0n ? "" : "+"}${nativeText(chain, wei)}`
}

/** `wei` per gas as gwei, an exact decimal string. */
export function gweiText(wei: bigint): string {
  return formatAmount(wei, GWEI_DECIMALS)
}

/** `seconds` since the epoch as an ISO 8601 time in UTC, to the second. */
export function isoTime(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")
}
