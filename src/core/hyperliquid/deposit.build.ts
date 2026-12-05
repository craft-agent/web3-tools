import { checkDeposit, type DepositFacts } from "./deposit.check"
import { planDeposit, type DepositEnv, type DepositPlan } from "./deposit.plan"
import type { DepositArgs } from "./deposit.schema"

/** A deposit with what the chain and the venue answered: the one `describe`, `measure` and `execute` all mean. */
export type BuiltDeposit = DepositPlan & DepositFacts

/**
 * The deposit the arguments mean, as the chain and the venue stand: the plan (see `planDeposit`) and everything its
 * checks read and refuse (see `checkDeposit`). Nothing is signed or sent.
 */
export async function buildDeposit(args: DepositArgs, env: DepositEnv): Promise<BuiltDeposit> {
  const plan = await planDeposit(args, env)
  return { ...plan, ...(await checkDeposit(plan, env)) }
}
