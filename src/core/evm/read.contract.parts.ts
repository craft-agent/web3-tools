import { evmChain, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type ClientOptions, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { resolveBlock, type BlockArg, type PinnedBlock } from "./block"
import { resolveContractAbi, type ProxyDetection, type ResolvedAbi } from "./proxy"
import { guessFunctions, type Guess } from "./read.contract.guess"
import { listAbi, type AbiListing } from "./read.contract.items"
import { readState, type StateRank, type StateReading } from "./read.contract.state"
import { required, resolveSubject } from "./read.subject"
import { LATEST_BLOCK } from "./reads"

/** What a read of one contract is given: the method and the field the contract is named in (for the messages), and the arguments. */
export type ContractQuery = {
  method: string
  field: string
  chain?: string
  subject?: string
  block?: BlockArg
}

/** What `contract` and `risk` read of one contract, at the one block `pinned` names. */
export type ContractParts = {
  chain: EvmChain
  options: ClientOptions
  client: JsonRpcClient
  address: string
  ens: string | null
  pinned: PinnedBlock
  resolved: ResolvedAbi
  /** Whether the contract's or its implementation's verified ABI was read. */
  verified: boolean
  listing: AbiListing
  /** Empty without a verified ABI. */
  reading: StateReading
  /** Only without a verified ABI. */
  guess: Guess | undefined
}

function notAContract(chain: EvmChain, address: string, block: PinnedBlock, held: ProxyDetection): ToolError {
  const account = `${address} is an account, not a contract, on ${chain.name} at block ${block.number}`
  return new ToolError(
    "invalid_argument",
    held.delegate_to === undefined ? `${account}.` : `${account}; it delegates to ${held.delegate_to} (EIP-7702).`,
  )
}

/**
 * Resolves the contract `query` names, pins one block, and reads what both `contract` and `risk` need at it: the proxy
 * pattern and verified ABI (`resolveContractAbi`), the ABI's lists, and, with a verified ABI, its state (read in
 * `rank` order) or, without one, the selectors its code compares against and the names a database gives them. An
 * address that holds no code, or an EIP-7702 delegation, is `invalid_argument`.
 */
export async function readContractParts(
  query: ContractQuery,
  ctx: ToolContext,
  deps: RpcDeps,
  rank?: StateRank,
): Promise<ContractParts> {
  const chain = evmChain(required(query.chain, "chain", query.method))
  const options = { ...deps, signal: ctx.signal }
  const { address, ens } = await resolveSubject(required(query.subject, query.field, query.method), chain, options)
  const client = evmClient(chain, options)
  const pinned = await resolveBlock(client, query.block ?? LATEST_BLOCK)
  const resolved = await resolveContractAbi(chain, client, address, pinned, options)
  if (resolved.proxy.kind !== "contract") throw notAContract(chain, address, pinned, resolved.proxy)
  const verified = resolved.contract.status === "verified" || resolved.implementation?.status === "verified"
  const listing = listAbi(resolved.abi)
  const [reading, guess] = await Promise.all([
    verified
      ? readState(client, chain, address, pinned, resolved.abi, rank)
      : { state: [], state_omitted: 0, state_unread: [] },
    verified ? undefined : guessFunctions(client, address, resolved, pinned, options),
  ])
  return { chain, options, client, address, ens, pinned, resolved, verified, listing, reading, guess }
}
