import { formatAmount } from "../amount"
import { cctpRoute } from "../chains/cctp"
import { CCTP_USDC_DECIMALS } from "../cctp/withdrawal-fee"
import { ownAddresses, resolveAccount } from "../signer/accounts"
import type { CallDescription, CallFact, CallHeadline, CallValue, ToolContext } from "../tool"
import { ownerFact } from "../write/describe"
import { USDC_NAME, USDC_TOKEN_INDEX, type SpotToken } from "./listing.tokens"
import { buildMove } from "./move.build"
import { moveEnv, type MovePlan, type MoveSource, type SendMove } from "./move.plan"
import { evmAddressOf, requestOf } from "./move.request"
import type { MoveArgs } from "./move.schema"
import { cutText } from "./text"
import type { VenueDeps } from "./venue"
import { plannedWire } from "./write.wire"

/** The headline of a move: what it moves, from where to where. */
function headlineOf({ move, network }: MovePlan): CallHeadline {
  const { amount } = move
  if (move.kind === "withdraw") {
    return {
      text: "Withdraw {amount} USDC from {network} to {chain}",
      values: { amount, network: network.name, chain: move.chain.name },
    }
  }
  if (move.kind === "send") {
    return {
      text: "Send {amount} {token} on {network}",
      values: { amount, token: tokenName(move.token), network: network.name },
    }
  }
  return { text: "Transfer {amount} USDC on {network}", values: { amount, network: network.name } }
}

/** A token as a figure of it names it: USDC, or the name the listing gives, which is data. */
function tokenName(token: SpotToken): string {
  return token.index === USDC_TOKEN_INDEX ? USDC_NAME : cutText(token.name)
}

/** The token as the prompt shows it: USDC, or the token's id with the name it was listed under quoted, since a name is chosen by whoever deployed it. */
function tokenValue(token: SpotToken): string | CallValue {
  if (token.index === USDC_TOKEN_INDEX) return USDC_NAME
  return { text: '{id} named "{name}"', values: { id: token.tokenId, name: cutText(token.name) } }
}

function amountFact(amount: string, token: string): CallFact {
  return { label: "Amount", value: { text: "{amount} {token}", values: { amount, token } } }
}

function fromFact(source: MoveSource): CallFact {
  return { label: "From", value: { text: source === "perp" ? "the perp balance" : "the spot balance" } }
}

function openingFact({ opens }: SendMove): CallFact[] {
  if (opens === null) return []
  const text = opens === "from" ? "1 USDC, taken from the amount" : "1 USDC, taken beside the amount"
  return [{ label: "Opens an account", value: { text } }]
}

/**
 * The facts of a move, the recipient that counts first, then whether it is one of the person's own wallets, the token,
 * where from, and the amount: none of what moves with the market (a balance, the fee as read) is among them.
 */
function factsOf(plan: MovePlan, own: CallFact): CallFact[] {
  const { move } = plan
  if (move.kind === "withdraw") {
    return [
      { label: "Recipient", value: move.recipient },
      own,
      { label: "Chain", value: move.chain.name },
      { label: "Token", value: USDC_NAME },
      fromFact(move.source),
      amountFact(move.amount, USDC_NAME),
      {
        label: "Max fee",
        value: {
          text: "at most {fee} USDC, taken from the amount",
          values: { fee: formatAmount(move.maxFee, CCTP_USDC_DECIMALS) },
        },
      },
    ]
  }
  if (move.kind === "send") {
    return [
      { label: "Recipient", value: move.recipient },
      own,
      { label: "Token", value: tokenValue(move.token) },
      fromFact(move.source),
      ...openingFact(move),
      amountFact(move.amount, tokenName(move.token)),
    ]
  }
  const text =
    move.to === "perp" ? "from the spot balance to the perp balance" : "from the perp balance to the spot balance"
  return [{ label: "Moves", value: { text } }, amountFact(move.amount, USDC_NAME)]
}

/**
 * What a move's prompt names as its targets: the wallet on its network, and for a withdrawal the recipient on its
 * chain and for a send the destination on its network, so an "always" answer covers that wallet and destination only. A
 * transfer's is the wallet alone. Nothing is read from the venue.
 */
export async function moveTargets(args: MoveArgs, ctx: ToolContext, deps: VenueDeps): Promise<string[]> {
  const { venue, runtime, stateDir } = moveEnv(args.network, ctx, deps)
  const { key } = venue.network
  const request = requestOf(args)
  const sender = await resolveAccount(args.account, "evm", runtime, stateDir)
  const account = `account:${key}/${sender.address}`
  if (request.kind === "withdraw") {
    return [account, `to:${cctpRoute(key, request.chain).key}/${evmAddressOf(request.to, "recipient")}`]
  }
  return request.kind === "send" ? [account, `to:${key}/${evmAddressOf(request.to, "recipient")}`] : [account]
}

/**
 * What the move will do, for the person approving it: the recipient, whether it is one of the person's own wallets,
 * the token, where from and the amount, and for a withdrawal the fee ceiling. The move is built and checked as
 * `execute` will, so one the venue would refuse is refused here. What the account holds and the fee as read are in no
 * description, since they move; the pins hold what is signed, without its nonce, which `execute` takes.
 */
export async function describeMove(args: MoveArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallDescription> {
  const env = moveEnv(args.network, ctx, deps)
  const plan = await buildMove(args, env)
  const recipient = plan.move.kind === "transfer" ? undefined : plan.move.recipient.toLowerCase()
  const own = recipient === undefined ? undefined : (await ownAddresses(env.runtime, env.stateDir)).evm.get(recipient)
  return {
    headline: headlineOf(plan),
    facts: factsOf(plan, ownerFact(own)),
    pins: {
      network: plan.network.key,
      sender: plan.sender.address,
      action: plannedWire(plan.action, plan.network.key),
    },
  }
}
