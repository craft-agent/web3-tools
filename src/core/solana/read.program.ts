import { solanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { solanaClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { parseSolanaAddress } from "./address"
import { PROGRAM_NAMES } from "./decode.known"
import { idlAddresses } from "./idl.account"
import { idlCache } from "./idl.cache"
import { lookupIdl } from "./idl.read"
import { summarizeIdl } from "./idl.summary"
import type { IdlLookup } from "./idl.types"
import {
  loaderOf,
  loaderV4Facts,
  programDataAddress,
  programDataFacts,
  type ProgramLoader,
} from "./read.program.loader"
import type { ProgramResult } from "./read.program.schema"
import type { SolanaAccount } from "./reads"
import { failureReason, isFailedRead } from "./read.failure"
import { readAccounts, SlotRead, slotSummary } from "./slot"

/** What `program` takes: the cluster's key and the program's address, both optional until the method needs them. */
export type ProgramArgs = { chain?: string; address?: string }

/** The facts the loader's own accounts give of a program; every field is `null` until read. */
type Deployment = Pick<
  ProgramResult,
  "upgradeable" | "upgrade_authority" | "last_deployed_slot" | "program_data" | "loader_v4"
>

const UNKNOWN: Deployment = {
  upgradeable: null,
  upgrade_authority: null,
  last_deployed_slot: null,
  program_data: null,
  loader_v4: null,
}

type Followup = { accounts: (SolanaAccount | null)[] | undefined; failure: string }

function loaderV4Deployment(program: SolanaAccount, notRead: string[]): Deployment {
  const facts = loaderV4Facts(program)
  if (facts === undefined) {
    notRead.push("The program account does not hold a Loader v4 state in its first 48 bytes.")
    return UNKNOWN
  }
  return {
    upgradeable: facts.status !== "finalized",
    upgrade_authority: facts.authority,
    last_deployed_slot: facts.slot.toString(),
    program_data: null,
    loader_v4: { status: facts.status, next_version: facts.nextVersion },
  }
}

function upgradeableDeployment(
  dataAddress: string | undefined,
  { accounts, failure }: Followup,
  notRead: string[],
): Deployment {
  if (dataAddress === undefined) {
    notRead.push("The program account does not name a ProgramData account.")
    return UNKNOWN
  }
  if (accounts === undefined) {
    notRead.push(`The ProgramData account ${dataAddress} was not read: ${failure}`)
    return UNKNOWN
  }
  const account = accounts[0]
  if (account === null) {
    notRead.push(`The ProgramData account ${dataAddress} does not exist: the program may have been closed.`)
    return UNKNOWN
  }
  const facts = programDataFacts(account)
  if (facts === undefined) {
    notRead.push(`The account ${dataAddress} is not the ProgramData account of a BPF Upgradeable Loader program.`)
    return UNKNOWN
  }
  return {
    upgradeable: facts.authority !== null,
    upgrade_authority: facts.authority,
    last_deployed_slot: facts.slot.toString(),
    program_data: { address: dataAddress, size: facts.size },
    loader_v4: null,
  }
}

function deploymentOf(
  loader: ProgramLoader,
  program: SolanaAccount,
  dataAddress: string | undefined,
  followup: Followup,
  notRead: string[],
): Deployment {
  if (loader === "bpf_upgradeable") return upgradeableDeployment(dataAddress, followup, notRead)
  if (loader === "loader_v4") return loaderV4Deployment(program, notRead)
  if (loader === "none") {
    notRead.push(`The owner ${program.owner} is none of the loaders this read knows, so its deployment is not read.`)
    return UNKNOWN
  }
  return { ...UNKNOWN, upgradeable: false }
}

function idlOf(
  address: string,
  followup: Followup,
  firstIdlIndex: number,
  chain: string,
  notRead: string[],
): { lookup: IdlLookup; idl: ProgramResult["idl"] } {
  const { accounts, failure } = followup
  const lookup: IdlLookup =
    accounts === undefined
      ? { status: "not_read", reason: `The read of its IDL accounts failed: ${failure}` }
      : lookupIdl(address, idlAddresses(address), [accounts[firstIdlIndex], accounts[firstIdlIndex + 1]])
  if (lookup.status === "not_read") notRead.push(`The IDL was not read: ${lookup.reason}`)
  if (lookup.status !== "read") return { lookup, idl: null }
  idlCache.set(chain, address, lookup.loaded)
  if (lookup.loaded.idl.format === "codama") {
    notRead.push("The IDL is a Codama one: only its names are listed, and nothing decodes with it.")
  }
  return { lookup, idl: summarizeIdl(lookup.loaded) }
}

/**
 * What the program at `address` on `chain` is, at one slot: its loader, whether and by whom it can be upgraded, when
 * it was last deployed and the IDL it publishes (Program Metadata's first, then the legacy Anchor account). The
 * program account is read first; its ProgramData and both IDL accounts follow in one request pinned to that slot. An
 * address that is no executable account is `invalid_argument`; a failure of that second request leaves what it
 * carried `null` and in `not_read`, and the IDL `not_read`, never `none`.
 */
export async function readProgram(args: ProgramArgs, ctx: ToolContext, deps: RpcDeps): Promise<ProgramResult> {
  if (args.chain === undefined || args.address === undefined) {
    throw new ToolError("invalid_argument", 'Method "program" needs `chain` and `address`.')
  }
  const chain = solanaChain(args.chain)
  const address = parseSolanaAddress(args.address, "address")
  const client = solanaClient(chain, { ...deps, signal: ctx.signal })
  const read = new SlotRead({ signal: ctx.signal })
  const [program] = await readAccounts(client, read, [address], { encoding: "base64" })
  if (program === null || !program.executable) {
    throw new ToolError("invalid_argument", `${address} is not a program on ${chain.key}.`)
  }
  const loader = loaderOf(program.owner)
  const dataAddress = loader === "bpf_upgradeable" ? programDataAddress(program) : undefined
  const idlAddress = idlAddresses(address)
  const followup: Followup = { accounts: undefined, failure: "" }
  try {
    followup.accounts = await readAccounts(
      client,
      read,
      [...(dataAddress === undefined ? [] : [dataAddress]), idlAddress.programMetadata, idlAddress.anchorLegacy],
      { encoding: "base64" },
    )
  } catch (error) {
    if (!isFailedRead(error)) throw error
    followup.failure = failureReason(error)
  }
  const notRead: string[] = []
  const deployment = deploymentOf(loader, program, dataAddress, followup, notRead)
  const { lookup, idl } = idlOf(address, followup, dataAddress === undefined ? 0 : 1, chain.key, notRead)
  return {
    chain: chain.key,
    address,
    slot: slotSummary(read),
    name: PROGRAM_NAMES[address] ?? null,
    loader,
    owner: program.owner,
    executable: program.executable,
    ...deployment,
    idl,
    idl_status: lookup.status,
    not_read: notRead,
  }
}
