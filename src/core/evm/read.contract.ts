import type { RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import type { VerifiedLookup } from "./abi.sources.types"
import { unaskedWords } from "./abi.sources.words"
import type { BlockArg } from "./block"
import { classifyPowers } from "./contract.powers"
import type { ResolvedAbi } from "./proxy"
import { readContractParts } from "./read.contract.parts"
import type { ContractResult } from "./read.contract.schema"
import { resolvedAbiSummary } from "./read.decode"
import { storageLayoutOf } from "./read.storage.layout"

/** What `contract` takes: the chain, the contract (an address or an ENS name) and the block it is read at. */
export type ContractArgs = { chain?: string; address?: string; block?: BlockArg }

/** What a lookup that is not verified says, for `not_read`; nothing for a verified one. */
function unverifiedNote(subject: string, lookup: VerifiedLookup | null): string[] {
  if (lookup === null || lookup.status === "verified") return []
  if (lookup.status === "unverified") return [`abi of the ${subject}: it is not verified${unaskedWords(lookup)}`]
  const failures = lookup.failures.map(({ source, reason }) => `${source}: ${reason}`).join("; ")
  return [`abi of the ${subject}: the verified sources could not be read (${failures})`]
}

function abiNotes(resolved: ResolvedAbi, verified: boolean): string[] {
  const { contract, implementation, implementation_address } = resolved
  return [
    ...unverifiedNote("contract", contract),
    ...unverifiedNote(`implementation ${implementation_address}`, implementation),
    ...(verified ? [] : ["functions, events, errors, notices and state: no verified ABI to read them from"]),
    ...(resolved.proxy.proxy !== null && implementation_address === null
      ? ["implementation: the proxy does not name one at this block"]
      : []),
  ]
}

/**
 * What a contract is and can do, at one block: its code size and proxy pattern, what the verified sources say (the
 * implementation's merged in for a proxy: functions, events, errors and NatSpec notices, each list capped with the
 * rest counted), the powers its write functions' names suggest (leads, not proof), and the plain values of its
 * argument-free view functions. Without a verified ABI, the selectors its code (its implementation's) compares
 * against are listed with the names a signature database gives them, as guesses, and the powers come from those.
 * An address that holds no code, or an EIP-7702 delegation, is `invalid_argument`. Every value is read at the one
 * block the result names.
 */
export async function readContract(args: ContractArgs, ctx: ToolContext, deps: RpcDeps): Promise<ContractResult> {
  const { chain, address, ens, pinned, resolved, verified, listing, reading, guess } = await readContractParts(
    { method: "contract", field: "address", chain: args.chain, subject: args.address, block: args.block },
    ctx,
    deps,
  )
  const own = resolved.contract.status === "verified" ? resolved.contract : null
  const { writes, ...abiLists } = listing
  return {
    chain: chain.key,
    address,
    ens,
    block: { number: String(pinned.number), hash: pinned.hash },
    code_size: resolved.proxy.code_size,
    proxy: resolved.proxy.proxy,
    verified: resolvedAbiSummary(resolved),
    name: own?.name ?? null,
    compiler: own?.compiler ?? null,
    match: own?.match ?? null,
    deployment: own?.deployment ?? null,
    ...abiLists,
    powers: guess ? classifyPowers(guess.candidates, "guessed_selectors") : classifyPowers(writes, "verified_abi"),
    ...reading,
    guessed: guess?.guessed ?? null,
    storage_layout: storageLayoutOf(resolved).layout !== null,
    not_read: [...abiNotes(resolved, verified), ...(guess?.not_read ?? [])],
  }
}
