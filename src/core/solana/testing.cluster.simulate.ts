import type { FakeRpcAnswer } from "../rpc/testing"
import { inContext, invalidParams } from "./testing.cluster.answers"
import { runTransaction } from "./testing.cluster.exec"
import { accountValue, type FakeAccounts } from "./testing.cluster.state"
import { signaturesVerify, type FakeSolanaTx } from "./testing.cluster.tx"

type SimulateConfig = {
  sigVerify?: boolean
  replaceRecentBlockhash?: boolean
  accounts?: { addresses?: unknown[]; encoding?: string }
}

/** What a dry run is made against: the cluster's slot and accounts, its rent rate and which blockhashes it takes. */
export type SimulationRun = {
  slot: bigint
  accounts: FakeAccounts
  lamportsPerByte: bigint
  takesBlockhash: (blockhash: string) => boolean
}

/**
 * What `simulateTransaction` answers for `tx` and its `config`: its error, log and compute units, and the accounts
 * the config asks for as the run leaves them (base64 only). A signature that fails (with `sigVerify`) or a blockhash
 * the cluster does not take (without `replaceRecentBlockhash`) is the error, and nothing runs.
 */
export function simulationAnswer(tx: FakeSolanaTx, config: unknown, run: SimulationRun): FakeRpcAnswer {
  const { sigVerify, replaceRecentBlockhash, accounts: watched } = (config ?? {}) as SimulateConfig
  if (watched !== undefined && watched.encoding !== "base64") {
    return invalidParams("The fake returns the accounts of a simulation as base64 only.")
  }
  const refusal =
    sigVerify === true && !signaturesVerify(tx)
      ? "SignatureFailure"
      : replaceRecentBlockhash !== true && !run.takesBlockhash(tx.message.recentBlockhash)
        ? "BlockhashNotFound"
        : undefined
  const result = refusal
    ? undefined
    : runTransaction(run.accounts, tx, { lamportsPerByte: run.lamportsPerByte, forceFail: false })
  const err = refusal ?? result?.err ?? null
  const left =
    watched === undefined || err !== null || result === undefined
      ? null
      : (watched.addresses ?? []).map((address) => accountValue(result.accounts, String(address), "base64"))
  return inContext(run.slot, {
    err,
    logs: result?.logs ?? [],
    accounts: left,
    unitsConsumed: result?.unitsConsumed ?? 0,
    returnData: null,
  })
}
