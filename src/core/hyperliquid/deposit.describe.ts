import { CCTP_MESSENGER_V2 } from "../chains/cctp"
import { feeFact } from "../evm/send.describe"
import { resolveAccount } from "../signer/accounts"
import type { CallDescription, CallFact, CallHeadline, ToolContext } from "../tool"
import { contractValue } from "../write/describe"
import { buildDeposit, type BuiltDeposit } from "./deposit.build"
import { depositEnv, type DepositDeps } from "./deposit.plan"
import type { DepositArgs } from "./deposit.schema"
import { USDC_NAME } from "./listing.tokens"
import { formatUsdc } from "./usdc"

function headlineOf({ kind, amount, route, network }: BuiltDeposit): CallHeadline {
  const values = { amount: formatUsdc(amount), chain: route.chain.name }
  return kind === "approve"
    ? { text: "Approve {amount} USDC on {chain} for a Hyperliquid deposit", values }
    : { text: "Deposit {amount} USDC from {chain} to {network}", values: { ...values, network: network.name } }
}

/** What an approval shows: the messenger it is for, the USDC, the amount and that it is for one deposit. */
function approvalFacts(plan: BuiltDeposit): CallFact[] {
  const { spender, route, symbol, amount } = plan
  return [
    {
      label: "Spender",
      value: { text: "{address}, the TokenMessengerV2 of Circle's CCTP", values: { address: spender } },
    },
    { label: "Token", value: contractValue(route.usdc, symbol) },
    {
      label: "Approves",
      value: { text: "{amount} USDC, for one deposit", values: { amount: formatUsdc(amount) } },
    },
  ]
}

function creditsFact(plan: BuiltDeposit): CallFact {
  const text =
    plan.credits === "perp"
      ? "this wallet's own Hyperliquid account, its perp balance"
      : "this wallet's own Hyperliquid account, its spot balance"
  return { label: "Credits", value: { text } }
}

/**
 * What a deposit shows: the account credited and the balance, the token, what opening the account costs when it has
 * none, the amount and Circle's fee ceiling. The fee as quoted is in none of them, since it moves.
 */
function depositFacts(plan: BuiltDeposit): CallFact[] {
  const { sender, route, symbol, opening, amount, maxCircleFee } = plan
  const opens: CallFact[] =
    opening === null
      ? []
      : [
          {
            label: "Opens an account",
            value: {
              text: "{fee} USDC, taken from what arrives",
              values: { fee: formatUsdc(opening) },
            },
          },
        ]
  return [
    creditsFact(plan),
    { label: "Account", value: sender.address },
    { label: "Token", value: contractValue(route.usdc, symbol) },
    ...opens,
    {
      label: "Amount",
      value: {
        text: "{amount} {token}",
        values: { amount: formatUsdc(amount), token: USDC_NAME },
      },
    },
    {
      label: "Circle fee",
      value: {
        text: "at most {fee} USDC, taken from the amount",
        values: { fee: formatUsdc(maxCircleFee) },
      },
    },
  ]
}

/**
 * What a deposit's prompt names as its targets, in the EVM tools' form: the wallet, and for an approval the spender,
 * for a deposit the Hyperliquid account on its network, so an "always" answer covers that wallet and destination only.
 * Nothing is read.
 */
export async function depositTargets(args: DepositArgs, ctx: ToolContext, deps: DepositDeps): Promise<string[]> {
  const env = depositEnv(args, ctx, deps)
  const sender = await resolveAccount(args.account, "evm", env.runtime, env.stateDir)
  const from = `from:${sender.address}`
  if (args.kind === "approve") return [from, `spender:${CCTP_MESSENGER_V2[env.network.key]}`]
  return [from, `to:hyperliquid/${env.network.key}/${sender.address}`]
}

/**
 * What the transaction will do, for the person approving it: for an approval the spender, the token and the amount, for
 * a deposit the account credited, the token, the amount and both fee ceilings. The deposit is built and checked as
 * `execute` will, so one that would be refused is refused here. Nothing that moves with the market (a balance, Circle's
 * quote) is in it; the pins hold what is signed, as for every EVM write.
 */
export async function describeDeposit(
  args: DepositArgs,
  ctx: ToolContext,
  deps: DepositDeps,
): Promise<CallDescription> {
  const plan = await buildDeposit(args, depositEnv(args, ctx, deps))
  const fee = feeFact({ chain: plan.route.chain, maxFee: plan.maxFee })
  return {
    headline: headlineOf(plan),
    facts: [...(plan.kind === "approve" ? approvalFacts(plan) : depositFacts(plan)), fee],
    pins: {
      chain: plan.route.key,
      from: plan.call.from,
      to: plan.call.to,
      value: String(plan.call.value),
      data: plan.call.data,
    },
  }
}
