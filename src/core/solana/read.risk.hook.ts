import type { JsonRpcClient } from "../rpc/client"
import { failureReason, isFailedRead } from "./read.failure"
import {
  loaderOf,
  loaderV4Facts,
  programDataAddress,
  programDataFacts,
  type ProgramLoader,
} from "./read.program.loader"
import type { SolanaAccount } from "./reads"
import { readAccounts, type SlotRead } from "./slot"

/** What was read of the program a transfer hook runs: the evidence for the finding, and what could not be told. */
export type HookProgram = { evidence: Record<string, unknown>; unknowns: string[] }

const CAN_CHANGE_TRANSFERS = "the program can be upgraded, and whoever may upgrade it can change what transfers do"

/** The loaders whose programs cannot be upgraded. */
const FIXED_LOADERS: readonly ProgramLoader[] = ["bpf_loader_2", "bpf_loader_1", "native"]

type Deployment = { upgradeable: boolean; upgrade_authority: string | null }

/** Whether, and by whom, `program` under `loader` can be upgraded; `undefined` where its loader's state cannot be told. */
async function deploymentOf(
  client: JsonRpcClient,
  read: SlotRead,
  program: SolanaAccount,
  loader: ProgramLoader,
): Promise<Deployment | undefined> {
  if (FIXED_LOADERS.includes(loader)) return { upgradeable: false, upgrade_authority: null }
  if (loader === "loader_v4") {
    const facts = loaderV4Facts(program)
    return facts && { upgradeable: facts.status !== "finalized", upgrade_authority: facts.authority }
  }
  const dataAddress = loader === "bpf_upgradeable" ? programDataAddress(program) : undefined
  if (dataAddress === undefined) return undefined
  const [data] = await readAccounts(client, read, [dataAddress], { encoding: "base64" })
  const facts = data ? programDataFacts(data) : undefined
  return facts && { upgradeable: facts.authority !== null, upgrade_authority: facts.authority }
}

/**
 * The program `program` that a mint's transfer hook runs, read at the read's slot, so that the finding can say whether
 * it can be upgraded and by whom: an upgradeable program (BPF Upgradeable Loader with an authority, or Loader v4 that is
 * not finalized) carries its upgrade authority and a note that whoever may upgrade it can change what transfers do. A
 * program that does not exist, is not executable or whose loader state cannot be told is named in `unknowns`; so is a
 * failed read: none of them reads as "not upgradeable".
 */
export async function readHookProgram(client: JsonRpcClient, read: SlotRead, program: string): Promise<HookProgram> {
  const unread = (reason: string): HookProgram => ({
    evidence: { program_read: false },
    unknowns: [`whether the transfer hook program ${program} can be upgraded: ${reason}`],
  })
  try {
    const [account] = await readAccounts(client, read, [program], { encoding: "base64" })
    if (!account) return unread("the account does not exist")
    if (!account.executable) return unread("the account is not a program")
    const loader = loaderOf(account.owner)
    const deployment = await deploymentOf(client, read, account, loader)
    if (deployment === undefined) return unread("its loader's state could not be read")
    const note = deployment.upgradeable ? { note: CAN_CHANGE_TRANSFERS } : {}
    return { evidence: { program_read: true, loader, ...deployment, ...note }, unknowns: [] }
  } catch (error) {
    if (!isFailedRead(error)) throw error
    return unread(`the read failed (${failureReason(error)})`)
  }
}
