import type { EvmChain } from "../chains/evm"
import type { HyperliquidNetwork } from "../chains/hyperliquid"
import type { ToolError } from "../errors"
import type { ClientOptions } from "../rpc/client"
import type { ToolContext } from "../tool"
import type { LedgerEntry, WriteSender } from "../write/types"
import type { UserAction } from "./action"
import { formatExact, type Decimal } from "./decimal"
import type { SpotToken } from "./listing.tokens"
import type { TransferSide } from "./move.schema"
import { refusal } from "./order.refusal"
import { venueEnv } from "./write"
import type { VenueDeps } from "./venue"
import type { VenueEnv, VenuePlan } from "./write.driver"

/** The most decimals the venue takes in an amount of a move. */
export const MAX_AMOUNT_DECIMALS = 8

/** What a move reaches: the venue, the wallets, and the clients HyperEVM is read through. */
export type MoveEnv = VenueEnv & { rpc: ClientOptions }

/** What every kind of move is built from: the environment, the sender and its address in lower case, as the venue writes it. */
export type MoveBase = { env: MoveEnv; sender: WriteSender; user: string }

/** The balance a move draws on. */
export type MoveSource = "perp" | "spot"

/** A withdrawal: `amount` of USDC from the `source` balance to `recipient` on `chain`, the forwarding fee at most `maxFee`. */
export type WithdrawMove = {
  kind: "withdraw"
  chain: EvmChain
  recipient: string
  amount: string
  source: MoveSource
  maxFee: bigint
  /** The amount less the fee read, as a decimal. */
  arrives: string
}

/**
 * A send of `amount` of `token` to the account `recipient`. `opens` says how the 1 USDC the venue takes to open an
 * account that does not exist yet is taken: `from` the amount, or `beside` it; `null` when the account exists.
 */
export type SendMove = {
  kind: "send"
  recipient: string
  token: SpotToken
  amount: string
  source: MoveSource
  opens: "from" | "beside" | null
}

/** A transfer of `amount` of USDC to the account's own `to` balance. */
export type TransferMove = { kind: "transfer"; to: TransferSide; amount: string }

/** Everything a move is, resolved once: the one action `describe`, `gate`, `measure` and `execute` all mean. */
export type MovePlan = {
  network: HyperliquidNetwork
  sender: WriteSender
  move: WithdrawMove | SendMove | TransferMove
  action: UserAction
  ledger: LedgerEntry
}

/** The venue, the wallets and the clients HyperEVM is read through, for the network `networkKey` names; the clients are cancelled with the call. */
export function moveEnv(networkKey: string, ctx: ToolContext, deps: VenueDeps): MoveEnv {
  return { ...venueEnv(networkKey, ctx, deps), rpc: { ...deps, signal: ctx.signal } }
}

/** The refusal of a move that draws on more than the sender has free of `name` in its `balance`. */
export function shortOf(
  { sender, env }: Pick<MoveBase, "sender" | "env">,
  balance: MoveSource,
  free: Decimal,
  name: string,
  why: string,
): ToolError {
  return refusal(
    `${sender.address} has ${formatExact(free)} ${name} free in its ${balance} balance on ${env.venue.network.name}, less than ${why}. Move less.`,
  )
}

/** What a move signs and records: the action, and a ledger row of the call's kind whose amount is in the token's smallest units. */
export function lockedMove({ sender, network, action, ledger }: MovePlan): VenuePlan {
  return { sender, network: network.key, action, ledger }
}
