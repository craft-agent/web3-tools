import type { EvmChain } from "../chains/evm"
import { isAbortError, ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { decodeResult } from "./abi.codec"
import { canonicalSignature, itemSelector } from "./abi.signature"
import type { AbiItem } from "./abi.types"
import type { PinnedBlock } from "./block"
import { readMany } from "./multicall"
import type { MergedAbiItem } from "./proxy"
import type { ContractResult } from "./read.contract.schema"

/** The most state functions that are called. */
export const MAX_STATE = 25

/** The state functions that are read first, in this order; the rest follow alphabetically. */
const PRIORITY = [
  "owner",
  "getOwner",
  "admin",
  "pendingOwner",
  "paused",
  "implementation",
  "name",
  "symbol",
  "decimals",
  "totalSupply",
  "cap",
]

/** A constant is written in capitals (`DOMAIN_SEPARATOR`); its value is in the code, so it is not worth a call. */
const CONSTANT_NAME = /^(?=.*[A-Z])[A-Z0-9_]+$/

/** The result types that read as one plain value. */
const SIMPLE_OUTPUT = /^(?:address|bool|u?int\d+|bytes\d*|string)$/

/** What reading a contract's state came to. */
export type StateReading = Pick<ContractResult, "state" | "state_omitted" | "state_unread">

/** Which state functions are called first: a function with a lower rank is read before one with a higher, the rest of a tie alphabetically. */
export type StateRank = (name: string) => number

function isStateFunction({ item }: MergedAbiItem): boolean {
  const [output] = item.outputs ?? []
  return (
    item.type === "function" &&
    (item.stateMutability === "view" || item.stateMutability === "pure") &&
    item.inputs.length === 0 &&
    item.outputs?.length === 1 &&
    SIMPLE_OUTPUT.test((output as { type: string }).type) &&
    !CONSTANT_NAME.test(item.name)
  )
}

function priorityOf(name: string): number {
  const index = PRIORITY.indexOf(name)
  return index < 0 ? PRIORITY.length : index
}

function byRank(rank: StateRank): (a: AbiItem, b: AbiItem) => number {
  return (a, b) => rank(a.name) - rank(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

function unreadBecause(items: readonly AbiItem[], reason: string): StateReading["state_unread"] {
  return items.map((item) => ({ function: canonicalSignature(item), reason }))
}

/**
 * Calls the argument-free view and pure functions of `abi` that answer one plain value (an address, a flag, a number,
 * `bytesN`, a string or bytes) on `address` at `block`, and decodes the answers. Constants (names in capitals) are
 * skipped; `owner`, `admin`, `paused`, `implementation` and the token facts come first, the rest alphabetically, and
 * at most 25 are called, the others counted. A function that reverted, whose answer does not decode, or whose batch
 * failed is listed as unread with the reason, so a value that was not read is never read as an answer. A caller
 * that needs other functions first gives its own `rank`.
 */
export async function readState(
  client: JsonRpcClient,
  chain: EvmChain,
  address: string,
  block: PinnedBlock,
  abi: readonly MergedAbiItem[],
  rank: StateRank = priorityOf,
): Promise<StateReading> {
  const candidates = abi
    .filter(isStateFunction)
    .map(({ item }) => item)
    .sort(byRank(rank))
  const items = candidates.slice(0, MAX_STATE)
  const omitted = candidates.length - items.length
  if (items.length === 0) return { state: [], state_omitted: omitted, state_unread: [] }
  let results: Awaited<ReturnType<typeof readMany>>
  try {
    results = await readMany(
      client,
      chain,
      items.map((item) => ({ to: address, data: itemSelector(item) })),
      block.tag,
    )
  } catch (error) {
    if (isAbortError(error) || !(error instanceof ToolError)) throw error
    return { state: [], state_omitted: omitted, state_unread: unreadBecause(items, `${error.code}: ${error.message}`) }
  }
  const state: StateReading["state"] = []
  const unread: StateReading["state_unread"] = []
  items.forEach((item, index) => {
    const result = results[index]
    const signature = canonicalSignature(item)
    if (!result?.ok) {
      unread.push({ function: signature, reason: "the call reverted" })
      return
    }
    const [decoded] = decodeResult(item, result.data) ?? []
    if (!decoded) {
      const outputType = item.outputs?.[0]?.type
      unread.push({
        function: signature,
        reason: result.data === "0x" ? "it answered nothing" : `its answer does not decode as ${outputType}`,
      })
      return
    }
    const { type, value, invalid_utf8, truncated_from } = decoded
    state.push({
      function: signature,
      type,
      value,
      ...(invalid_utf8 === undefined ? {} : { invalid_utf8 }),
      ...(truncated_from === undefined ? {} : { truncated_from }),
    })
  })
  return { state, state_omitted: omitted, state_unread: unread }
}
