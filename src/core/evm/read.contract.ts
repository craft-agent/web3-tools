import { evmChain, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import type { VerifiedLookup } from "./abi.sources.types"
import { resolveBlock, type BlockArg, type PinnedBlock } from "./block"
import { classifyPowers } from "./contract.powers"
import { resolveContractAbi, type ProxyDetection, type ResolvedAbi } from "./proxy"
import { guessFunctions } from "./read.contract.guess"
import { listAbi } from "./read.contract.items"
import type { ContractResult } from "./read.contract.schema"
import { readState } from "./read.contract.state"
import { resolvedAbiSummary } from "./read.decode"
import { storageLayoutOf } from "./read.storage.layout"
import { required, resolveSubject } from "./read.subject"
import { LATEST_BLOCK } from "./reads"

/** What `contract` takes: the chain, the contract (an address or an ENS name) and the block it is read at. */
export type ContractArgs = { chain?: string; address?: string; block?: BlockArg }

function notAContract(chain: EvmChain, address: string, block: PinnedBlock, held: ProxyDetection): ToolError {
  const account = `${address} is an account, not a contract, on ${chain.name} at block ${block.number}`
  return new ToolError(
    "invalid_argument",
    held.delegate_to === undefined ? `${account}.` : `${account}; it delegates to ${held.delegate_to} (EIP-7702).`,
  )
}

/** What a lookup that is not verified says, for `not_read`; nothing for a verified one. */
function unverifiedNote(subject: string, lookup: VerifiedLookup | null): string[] {
  if (lookup === null || lookup.status === "verified") return []
  if (lookup.status === "unverified") return [`abi of the ${subject}: it is not verified`]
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
  const chain = evmChain(required(args.chain, "chain", "contract"))
  const options = { ...deps, signal: ctx.signal }
  const { address, ens } = await resolveSubject(required(args.address, "address", "contract"), chain, options)
  const client = evmClient(chain, options)
  const pinned = await resolveBlock(client, args.block ?? LATEST_BLOCK)
  const resolved = await resolveContractAbi(chain, client, address, pinned, options)
  if (resolved.proxy.kind !== "contract") throw notAContract(chain, address, pinned, resolved.proxy)
  const verified = resolved.contract.status === "verified" || resolved.implementation?.status === "verified"
  const listing = listAbi(resolved.abi)
  const [reading, guess] = await Promise.all([
    verified
      ? readState(client, chain, address, pinned, resolved.abi)
      : { state: [], state_omitted: 0, state_unread: [] },
    verified ? undefined : guessFunctions(client, address, resolved, pinned, options),
  ])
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
