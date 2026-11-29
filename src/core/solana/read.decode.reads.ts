import type { JsonRpcClient } from "../rpc/client"
import { idlAddresses } from "./idl.account"
import { idlCache } from "./idl.cache"
import { lookupIdl } from "./idl.read"
import type { IdlLookup } from "./idl.types"
import { tableOutcome, type TableOutcome } from "./lookup"
import type { IdlAnswer } from "./read.decode.instruction"
import { failureReason, isFailedRead } from "./read.failure"
import { readAccounts, type SlotRead } from "./slot"

/** IDLs are looked up for at most this many programs of one call: each lookup reads two accounts that may be large. */
export const MAX_IDL_PROGRAMS = 8

/** What one `decode` read of the cluster found: each lookup table by address, and each program's IDL. */
export type ChainFacts = { tables: Map<string, TableOutcome>; idls: Map<string, IdlAnswer> }

/**
 * The lookup `tables` and the IDLs of `programs`, read together at the read's slot in one `getMultipleAccounts` (more
 * than 100 addresses go in requests of 100, each pinned to the first answer's slot). An IDL read in the last ten
 * minutes comes from the cache and is not asked again; one that is read is cached. A request that fails leaves every
 * table and IDL it carried `not_read` with the failure, never missing or without an IDL, and the cache untouched.
 * Programs past the {@link MAX_IDL_PROGRAMS}th that need a read are `not_read` too.
 */
export async function readChainFacts(
  client: JsonRpcClient,
  read: SlotRead,
  chain: string,
  tables: readonly string[],
  programs: readonly string[],
): Promise<ChainFacts> {
  const facts: ChainFacts = { tables: new Map(), idls: new Map() }
  const pending: string[] = []
  for (const program of programs) {
    const cached = idlCache.get(chain, program)
    if (cached !== undefined) facts.idls.set(program, { lookup: { status: "read", loaded: cached }, cached: true })
    else if (pending.length < MAX_IDL_PROGRAMS) pending.push(program)
    else {
      const reason = `The IDLs of at most ${MAX_IDL_PROGRAMS} programs are looked up in one call.`
      facts.idls.set(program, { lookup: { status: "not_read", reason }, cached: false })
    }
  }
  const idls = pending.map((program) => ({ program, addresses: idlAddresses(program) }))
  const addresses = [...tables, ...idls.flatMap(({ addresses }) => [addresses.programMetadata, addresses.anchorLegacy])]
  if (addresses.length === 0) return facts
  let accounts: Awaited<ReturnType<typeof readAccounts>> | undefined
  let failure = ""
  try {
    accounts = await readAccounts(client, read, addresses, { encoding: "base64" })
  } catch (error) {
    if (!isFailedRead(error)) throw error
    failure = failureReason(error)
  }
  tables.forEach((table, index) => {
    const account = accounts?.[index]
    facts.tables.set(table, account === undefined ? { status: "not_read", reason: failure } : tableOutcome(account))
  })
  idls.forEach(({ program, addresses: where }, index) => {
    const first = tables.length + index * 2
    const lookup: IdlLookup =
      accounts === undefined
        ? { status: "not_read", reason: `The read of its IDL accounts failed: ${failure}` }
        : lookupIdl(program, where, [accounts[first], accounts[first + 1]])
    if (lookup.status === "read") idlCache.set(chain, program, lookup.loaded)
    facts.idls.set(program, { lookup, cached: false })
  })
  return facts
}
