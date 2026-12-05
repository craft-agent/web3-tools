import type { CallMeasure, ToolBounds, ToolContext } from "../tool"
import { ceilToNumber, PATH_SEPARATOR } from "../write/bounds"
import { buildDeposit } from "./deposit.build"
import { depositEnv, type DepositDeps } from "./deposit.plan"
import { DEPOSIT_KINDS, type DepositArgs } from "./deposit.schema"
import { UNITS_PER_USDC } from "./usdc"

/**
 * What a grant over `web3_hyperliquid_deposit` can limit beyond its targets, rate and expiry. `chain` is a `prefix`
 * bound, so that a grant can name a whole network (`mainnet`) or one chain of it (`mainnet/base`) alike.
 */
export const DEPOSIT_BOUNDS: ToolBounds = {
  kind: {
    kind: "oneOf",
    values: DEPOSIT_KINDS,
    description:
      "The transactions allowed: `approve` the allowance to Circle's messenger, `deposit` the burn that Circle forwards to the account.",
  },
  chain: {
    kind: "prefix",
    separator: PATH_SEPARATOR,
    description:
      "The networks and chains a deposit may come from: <network>/<chain key>, such as testnet/base-sepolia. <network> alone covers every chain that pairs with it.",
  },
  amount: {
    kind: "max",
    description: "The most USDC an approval or a deposit may be for, in whole USDC, rounded up.",
  },
  max_fee: { kind: "max", description: "The highest max_fee an approval or a deposit may give, in wei." },
  max_circle_fee: {
    kind: "max",
    description:
      "The highest max_circle_fee a deposit may give, in USDC's smallest unit (6 decimals); 0 for an approval, which takes none.",
  },
}

/**
 * This call's value for each bound of `DEPOSIT_BOUNDS`. The deposit is built as `execute` builds it, so a call the gate
 * refuses has no measure, and nothing is read beyond what the build reads. `amount` is in whole USDC, rounded up.
 */
export async function measureDeposit(args: DepositArgs, ctx: ToolContext, deps: DepositDeps): Promise<CallMeasure> {
  const plan = await buildDeposit(args, depositEnv(args, ctx, deps))
  return {
    kind: plan.kind,
    chain: `${plan.network.key}${PATH_SEPARATOR}${plan.route.key}`,
    amount: ceilToNumber((plan.amount + UNITS_PER_USDC - 1n) / UNITS_PER_USDC),
    max_fee: ceilToNumber(plan.maxFee),
    max_circle_fee: ceilToNumber(plan.maxCircleFee),
  }
}
