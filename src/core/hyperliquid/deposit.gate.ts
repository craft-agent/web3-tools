import { isToolError, ToolError } from "../errors"
import type { LockedPlan } from "../evm/send.build"
import { gateWrite } from "../evm/send.gate"
import type { ToolContext } from "../tool"
import type { Rebuild } from "../write/pipeline"
import { checkDeposit, checkDepositFunds } from "./deposit.check"
import {
  depositEnv,
  lockedDeposit,
  planDeposit,
  type DepositDeps,
  type DepositEnv,
  type DepositPlan,
} from "./deposit.plan"
import type { DepositArgs } from "./deposit.schema"

/** Reads what the deposit relies on and refuses what cannot work, then that the wallet can pay `max_fee`. */
async function checkAll(plan: DepositPlan, env: DepositEnv): Promise<void> {
  await checkDeposit(plan, env)
  await checkDepositFunds(env, plan)
}

/**
 * Every refusal that needs no answer from the person, before anyone is asked: an argument that does not go with the
 * kind, the sender, `sends_per_hour` and an earlier write still held by the node (before the chain is read, so a
 * deposit sent right after its approval is told to wait for it), then what `checkDeposit` reads and refuses, the
 * balance for `max_fee`, and a `max_fee` below what the network asks now, which the estimate of the transaction tells
 * (a call the chain would revert is refused there with its reason). Nothing is signed or sent.
 */
export async function gateDeposit(args: DepositArgs, ctx: ToolContext, deps: DepositDeps): Promise<void> {
  const env = depositEnv(args, ctx, deps)
  const plan = await planDeposit(args, env)
  await gateWrite(env, ctx, lockedDeposit(plan), () => checkAll(plan, env))
}

/**
 * A refusal of what the call was checked against that comes after the checks once passed, as `stale`: the chain or the
 * venue changed since, and nothing was sent.
 */
async function movedSince<T>(check: () => Promise<T>): Promise<T> {
  try {
    return await check()
  } catch (error) {
    if (!isToolError(error) || error.code !== "invalid_argument") throw error
    throw new ToolError(
      "stale",
      `What the call was checked against changed, and it no longer passes: ${error.message} Nothing was sent.`,
    )
  }
}

/**
 * Makes the deposit again under the ledger's lock, with the checks that need the chain and the venue as they stand: a
 * refusal there, after the call passed them once, is `stale` (the quote rose, the allowance was spent, the account
 * changed), as a fee that rose is.
 */
export function rebuildDeposit(args: DepositArgs, env: DepositEnv): Rebuild<LockedPlan> {
  return async () => {
    const plan = await planDeposit(args, env)
    return { plan: lockedDeposit(plan), check: () => movedSince(() => checkAll(plan, env)) }
  }
}
