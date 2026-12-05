import { parseAmount, parseUnits } from "../amount"
import { depositForBurnCall } from "../cctp/deposit-call"
import { CCTP_USDC_DECIMALS } from "../cctp/withdrawal-fee"
import { CCTP_MESSENGER_V2, cctpRoute, type CctpRoute } from "../chains/cctp"
import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { erc20Approve } from "../evm/calls"
import type { EvmCall } from "../evm/reads"
import type { SendDeps } from "../evm/send"
import { sendEnv, type LockedPlan, type SendEnv } from "../evm/send.build"
import { resolveAccount } from "../signer/accounts"
import type { ToolContext } from "../tool"
import type { LedgerEntry, WriteSender } from "../write/types"
import type { DepositArgs, DepositKind } from "./deposit.schema"
import type { TransferSide } from "./move.schema"
import { refusal } from "./order.refusal"
import { UNITS_PER_USDC, usd } from "./usdc"
import type { Venue, VenueDeps } from "./venue"
import { venueEnv } from "./write"

/** What a deposit's tool factory takes: the dependencies of an EVM write, and the venue's clock. */
export type DepositDeps = SendDeps & Pick<VenueDeps, "now">

/**
 * What a deposit reaches: the source chain with its client and the wallets, the network credited and its venue, and
 * mainnet's venue, which a testnet deposit reads once to see whether the account exists there.
 */
export type DepositEnv = SendEnv & { network: HyperliquidNetwork; route: CctpRoute; venue: Venue; mainnet: Venue }

/**
 * Everything a deposit is before the chain and the venue are read: the one transaction `describe`, `gate`, `measure`
 * and `execute` all mean, which comes from the arguments, the wallet and the tables alone.
 */
export type DepositPlan = {
  network: HyperliquidNetwork
  route: CctpRoute
  sender: WriteSender
  kind: DepositKind
  /** The amount in USDC's smallest unit. */
  amount: bigint
  /** The ceiling on the transaction's whole fee, in wei. */
  maxFee: bigint
  /** The ceiling on Circle's fee in USDC's smallest unit; 0 for an approval, which takes none. */
  maxCircleFee: bigint
  /** The balance credited; `null` for an approval. */
  credits: TransferSide | null
  /** Circle's TokenMessengerV2 of the network: what an approval's allowance is for and what a deposit calls. */
  spender: string
  /** The transaction to sign: the USDC's `approve(spender, amount)`, or the messenger's `depositForBurnWithHook`. */
  call: EvmCall
  ledger: LedgerEntry
}

/** What Circle's testnet takes in one deposit, in USDC's smallest unit: it fails without a word above it. */
const TESTNET_MAX_AMOUNT = 1000n * UNITS_PER_USDC

/**
 * The source chain with its client, the network credited and the venues, for the call's `chain` and `network`. A chain
 * that does not pair with the network is `invalid_argument`, listing the chains that do. The clients are cancelled with
 * the call.
 */
export function depositEnv(
  { chain, network }: Pick<DepositArgs, "chain" | "network">,
  ctx: ToolContext,
  deps: DepositDeps,
): DepositEnv {
  const route = cctpRoute(network, chain)
  const { venue } = venueEnv(network, ctx, deps)
  return {
    ...sendEnv(route.key, ctx, deps),
    network: venue.network,
    route,
    venue,
    mainnet: venueEnv("mainnet", ctx, deps).venue,
  }
}

/** What the deposit's transaction signs and records, as the part every EVM write shares. */
export function lockedDeposit({ sender, call, maxFee, ledger }: DepositPlan): LockedPlan {
  return { sender, call, maxFee, ledger }
}

/** The kind's own arguments: an approval takes none, a deposit both; the other kind's are refused. */
function creditsAndCeiling({ kind, to, max_circle_fee }: DepositArgs): {
  credits: TransferSide | null
  ceiling: bigint
} {
  if (kind === "approve") {
    if (to !== undefined || max_circle_fee !== undefined) {
      throw refusal(
        "`to` and `max_circle_fee` are for a `deposit`; an `approve` takes only `amount`, so leave them out.",
      )
    }
    return { credits: null, ceiling: 0n }
  }
  if (to === undefined || max_circle_fee === undefined) {
    throw refusal("A `deposit` needs `to` (`perp` or `spot`) and `max_circle_fee`.")
  }
  return { credits: to, ceiling: parseUnits(max_circle_fee, "max_circle_fee") }
}

/**
 * The deposit the arguments mean, from the arguments, the wallet and the tables alone: the arguments that do not go
 * with the kind, then the sender (a wallet with no key here is refused before the chain is asked anything), the amount
 * and the ceilings, and for a deposit what needs no read: on testnet an amount above what Circle's testnet takes, and
 * an amount that does not exceed `max_circle_fee`, which comes out of it. Nothing is read, signed or sent.
 */
export async function planDeposit(args: DepositArgs, env: DepositEnv): Promise<DepositPlan> {
  const { network, route } = env
  const { credits, ceiling } = creditsAndCeiling(args)
  const sender = await resolveAccount(args.account, "evm", env.runtime, env.stateDir)
  const amount = parseAmount(args.amount, CCTP_USDC_DECIMALS)
  const maxFee = parseUnits(args.max_fee, "max_fee")
  const spender = CCTP_MESSENGER_V2[network.key]
  const base = { network, route, sender, kind: args.kind, amount, maxFee, maxCircleFee: ceiling, credits, spender }
  if (credits === null) {
    const call = { from: sender.address, to: route.usdc, value: 0n, data: erc20Approve(spender, amount) }
    return { ...base, call, ledger: { kind: "approve", recipient: spender, token: route.usdc, amount: String(amount) } }
  }
  if (network.testnet && amount > TESTNET_MAX_AMOUNT) {
    throw refusal(
      `Circle's testnet forwards at most ${usd(TESTNET_MAX_AMOUNT)} in one deposit and fails without a word above it, so ${usd(amount)} is refused. Deposit ${usd(TESTNET_MAX_AMOUNT)} or less.`,
    )
  }
  if (amount <= ceiling) {
    throw refusal(
      `The amount ${usd(amount)} is not more than max_circle_fee, ${usd(ceiling)}, which Circle's fee may take out of it, so nothing could arrive. Deposit more, or lower max_circle_fee.`,
    )
  }
  const data = depositForBurnCall({
    network: network.key,
    usdc: route.usdc,
    amount,
    maxCircleFee: ceiling,
    account: sender.address,
    balance: credits,
  })
  const call = { from: sender.address, to: spender, value: 0n, data }
  return {
    ...base,
    call,
    ledger: { kind: "deposit", recipient: sender.address, token: route.usdc, amount: String(amount) },
  }
}
