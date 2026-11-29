import { ToolError } from "../errors"
import type { ClientOptions } from "../rpc/client"
import type { EvmChain } from "../chains/evm"
import { parseEvmAddress } from "./address"
import { isEnsName, resolveEnsName } from "./ens"

/** An address a read is about, and the ENS name it was given as (normalized); `null` for an address. */
export type Subject = { address: string; ens: string | null }

/** The address `input` names: an address, or an ENS name resolved on-chain (and shown as `ens`). */
export async function resolveSubject(input: string, chain: EvmChain, options: ClientOptions): Promise<Subject> {
  if (!isEnsName(input)) return { address: parseEvmAddress(input), ens: null }
  const { name, address } = await resolveEnsName(input, chain, options)
  return { address, ens: name }
}

/** `value` as a whole number of at least 1 and at most `max`; `fallback` when it is not given. A number outside that is `invalid_argument`. */
export function boundedCount(
  value: number | undefined,
  fallback: number,
  max: number,
  name: string,
  method: string,
): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new ToolError("invalid_argument", `Method "${method}" takes \`${name}\` as a whole number from 1 to ${max}.`)
  }
  return value
}

/** `value`, or `invalid_argument` saying method `method` needs `field`. */
export function required<T>(value: T | undefined, field: string, method: string): T {
  if (value === undefined) throw new ToolError("invalid_argument", `Method "${method}" needs \`${field}\`.`)
  return value
}
