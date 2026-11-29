import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { decodeResult } from "./abi.codec"
import { itemSelector, parseSignature } from "./abi.signature"
import { atBlock, type PinnedBlock } from "./block"
import { readMany, type CallResult } from "./multicall"
import { delegateOfCode } from "./proxy"
import { wordOf } from "./read.address.standards"
import { attempt, type Attempt } from "./read.risk.attempt"
import type { Controller } from "./read.risk.schema"
import { codeAt } from "./reads"

/** Who holds a role: the getter or proxy slot that named them, and their address in checksum case. */
export type Holder = { role: string; address: string }

/** The role holders that were looked at, and what could not be told of them. */
export type ControllerReading = { controllers: Controller[]; omitted: number; unknowns: string[] }

/** The most role holders that are looked at. */
export const MAX_CONTROLLERS = 8

/** The most owners of a multisig that are listed. */
const MAX_OWNERS = 10

/** The role of a proxy's admin: the address in its admin slot. */
export const PROXY_ADMIN_ROLE = "proxy_admin"

/** The role of a beacon proxy's beacon owner: who `owner()` of the beacon answers. */
export const BEACON_OWNER_ROLE = "beacon_owner"

/** The roles that hold the right to replace a proxy's code, as against the roles a contract's own getters name. */
export const PROXY_ROLES: readonly string[] = [PROXY_ADMIN_ROLE, BEACON_OWNER_ROLE]

/** The address nobody holds: a role set to it is held by no one. */
export const ZERO_ADDRESS = `0x${"0".repeat(40)}`

const EMPTY_CODE = "0x"

const GET_THRESHOLD = parseSignature("getThreshold() returns (uint256)")
const GET_OWNERS = parseSignature("getOwners() returns (address[])")
const GET_MIN_DELAY = parseSignature("getMinDelay() returns (uint256)")

/** What each contract holder is asked: a Safe's threshold and owners, then a timelock's minimum delay. */
const PROBES = [GET_THRESHOLD, GET_OWNERS, GET_MIN_DELAY].map(itemSelector)

type Kind = Omit<Controller, "role" | "address">

function ownersOf(result: CallResult | undefined): string[] | undefined {
  const value = result?.ok ? decodeResult(GET_OWNERS, result.data)?.[0]?.value : undefined
  return Array.isArray(value) && value.every((owner) => typeof owner === "string") ? (value as string[]) : undefined
}

/** A Safe when its threshold and owners answer and the threshold fits them, else a timelock when it has a delay, else a contract. */
function kindOfContract([threshold, owners, delay]: readonly (CallResult | undefined)[]): Kind {
  const needed = wordOf(threshold)
  const list = ownersOf(owners)
  if (needed !== undefined && list !== undefined && needed > 0n && needed <= BigInt(list.length)) {
    return {
      kind: "multisig",
      threshold: Number(needed),
      owners: list.slice(0, MAX_OWNERS),
      owners_omitted: Math.max(list.length - MAX_OWNERS, 0),
    }
  }
  const seconds = wordOf(delay)
  if (seconds !== undefined && seconds <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return { kind: "timelock", delay_seconds: Number(seconds) }
  }
  return { kind: "contract" }
}

/** What the code at each address says it is: nobody, a key, a delegated account or a contract (not yet told apart). */
async function kindsByCode(
  client: JsonRpcClient,
  addresses: readonly string[],
  block: PinnedBlock,
  unknowns: string[],
): Promise<{ kinds: Map<string, Kind>; contracts: string[] }> {
  const kinds = new Map<string, Kind>()
  const contracts: string[] = []
  const live = addresses.filter((address) => address !== ZERO_ADDRESS)
  if (live.length < addresses.length) kinds.set(ZERO_ADDRESS, { kind: "nobody" })
  const codes = await Promise.all(
    live.map((address) => attempt(() => atBlock(client, block, () => codeAt(client, address, block.tag)))),
  )
  live.forEach((address, index) => {
    const code = codes[index] as Attempt<string>
    if (!code.ok) {
      kinds.set(address, { kind: "unread" })
      unknowns.push(`what ${address} is: its code was not read (${code.reason})`)
    } else if (code.value === EMPTY_CODE) kinds.set(address, { kind: "key" })
    else if (delegateOfCode(code.value) !== null) kinds.set(address, { kind: "delegated_account" })
    else contracts.push(address)
  })
  return { kinds, contracts }
}

/**
 * What each of the `holders` is at `block`, for the first 8 (the rest counted): the zero address is `nobody`; an
 * address with no code a `key`; EIP-7702 delegated code a `delegated_account` (a key that runs code); a contract
 * a Safe `multisig` (`getThreshold()` and `getOwners()` answer, the threshold is at least 1 and at most the owners;
 * at most 10 owners listed, the rest counted), a `timelock` (`getMinDelay()` answers) or a plain `contract`.
 * Every contract is probed in one `readMany` at that block. A read that fails leaves the holder `unread` and is named
 * in `unknowns`, never read as a kind.
 */
export async function readControllers(
  client: JsonRpcClient,
  chain: EvmChain,
  holders: readonly Holder[],
  block: PinnedBlock,
): Promise<ControllerReading> {
  const listed = holders.slice(0, MAX_CONTROLLERS)
  const omitted = holders.length - listed.length
  const unknowns = omitted === 0 ? [] : [`what the ${omitted} role holders past the first ${MAX_CONTROLLERS} are`]
  const { kinds, contracts } = await kindsByCode(
    client,
    [...new Set(listed.map(({ address }) => address))],
    block,
    unknowns,
  )
  if (contracts.length > 0) {
    const calls = contracts.flatMap((to) => PROBES.map((data) => ({ to, data })))
    const probed = await attempt(() => readMany(client, chain, calls, block.tag))
    contracts.forEach((address, index) => {
      const from = index * PROBES.length
      kinds.set(
        address,
        probed.ok ? kindOfContract(probed.value.slice(from, from + PROBES.length)) : { kind: "unread" },
      )
    })
    if (!probed.ok) unknowns.push(`whether ${contracts.join(", ")} are multisigs or timelocks (${probed.reason})`)
  }
  return {
    controllers: listed.map(({ role, address }) => ({ role, address, ...(kinds.get(address) ?? { kind: "unread" }) })),
    omitted,
    unknowns,
  }
}
