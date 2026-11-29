import type { JsonRpcClient } from "../rpc/client"
import { failureReason, isFailedRead } from "./read.failure"
import { classifyAccount } from "./read.risk.kind"
import type { RoleHolder } from "./read.risk.power"
import { MAX_CONTROLLERS, type Controller } from "./read.risk.schema"
import type { SolanaAccount } from "./reads"
import { readAccounts, type SlotRead } from "./slot"

/** The roles that were looked at, and what could not be told of them. */
export type ControllerReading = { controllers: Controller[]; omitted: number; unknowns: string[] }

/** Roles an address holds before roles nobody holds, each in the order given. */
function heldFirst(holders: readonly RoleHolder[]): RoleHolder[] {
  return [...holders.filter(({ address }) => address !== null), ...holders.filter(({ address }) => address === null)]
}

/**
 * The accounts at `addresses` (`jsonParsed`, `null` for one that does not exist) at the read's slot, or why they could
 * not be read: a failed read is a result here, never an exception; any other error is thrown.
 */
export async function tryReadAccounts(
  client: JsonRpcClient,
  read: SlotRead,
  addresses: readonly string[],
): Promise<{ accounts: (SolanaAccount | null)[] } | { failure: string }> {
  if (addresses.length === 0) return { accounts: [] }
  try {
    return { accounts: await readAccounts(client, read, addresses, { encoding: "jsonParsed" }) }
  } catch (error) {
    if (!isFailedRead(error)) throw error
    return { failure: failureReason(error) }
  }
}

/**
 * What each role's holder is at the read's slot, for the first 8 roles (the rest counted): roles that have an address
 * come first, then the ones nobody holds (`nobody`). The holders' accounts are read together in one request; each is a
 * `key`, a `pda`, a `multisig` with its threshold and signers, a `program` or another program's `account`
 * (`classifyAccount`). A request that fails leaves every holder `unread` and is named in `unknowns`, never read as a
 * kind.
 */
export async function readControllers(
  client: JsonRpcClient,
  read: SlotRead,
  holders: readonly RoleHolder[],
): Promise<ControllerReading> {
  const listed = heldFirst(holders).slice(0, MAX_CONTROLLERS)
  const omitted = holders.length - listed.length
  const unknowns = omitted === 0 ? [] : [`what the ${omitted} role holders past the first ${MAX_CONTROLLERS} are`]
  const addresses = [...new Set(listed.flatMap(({ address }) => (address === null ? [] : [address])))]
  const found = await tryReadAccounts(client, read, addresses)
  const accounts = new Map<string, SolanaAccount | null>()
  if ("accounts" in found) addresses.forEach((address, index) => accounts.set(address, found.accounts[index] ?? null))
  else unknowns.push(`what ${addresses.join(", ")} are: their accounts were not read (${found.failure})`)
  return {
    controllers: listed.map(({ role, address }): Controller => {
      if (address === null) return { role, address, kind: "nobody" }
      const account = accounts.get(address)
      return { role, address, ...(account === undefined ? { kind: "unread" } : classifyAccount(address, account)) }
    }),
    omitted,
    unknowns,
  }
}
