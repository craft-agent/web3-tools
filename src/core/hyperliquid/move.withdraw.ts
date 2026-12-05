import { formatAmount, parseAmount } from "../amount"
import { cctpRoute } from "../chains/cctp"
import { CCTP_USDC_DECIMALS, readWithdrawalFee } from "../cctp/withdrawal-fee"
import { add, compareDecimals, type Decimal } from "./decimal"
import { findToken, readSpotTokens, USDC_NAME, USDC_TOKEN_INDEX } from "./listing.tokens"
import { ANSWER } from "./listing.shared"
import { readPerpFree, readSpotFree, readUnified } from "./move.funds"
import { shortOf, type MoveBase, type MovePlan } from "./move.plan"
import { evmAddressOf, refuseDeadEnd, type WithdrawRequest } from "./move.request"
import { refusal } from "./order.refusal"
import { decimalOf } from "./venue.decimal"

/**
 * What the venue takes for running the burn of a withdrawal, outside the action: about a cent, held with room, which a
 * withdrawal must leave free beside its amount.
 */
const BURN_COST: Decimal = { units: 5n, scale: 2 }

const usd = (units: bigint) => `${formatAmount(units, CCTP_USDC_DECIMALS)} ${USDC_NAME}`

/**
 * The withdrawal `request` asks for, from the account's perp balance (a standard account) or its spot balance (a
 * unified one). The chain must be one CCTP serves that pairs with the network, the recipient a 0x address that is not
 * the zero address or the old bridge, the amount at most 6 decimals. The forwarding fee is read from HyperEVM: above
 * `max_fee` it is refused, and so is an amount that does not exceed it. What is free must cover the amount and the
 * venue's own cent for the burn.
 */
export async function buildWithdraw(request: WithdrawRequest, base: MoveBase): Promise<MovePlan> {
  const { env, sender, user } = base
  const { venue } = env
  const route = cctpRoute(venue.network.key, request.chain)
  const recipient = evmAddressOf(request.to, "recipient")
  refuseDeadEnd(recipient)
  const units = parseAmount(request.amount, CCTP_USDC_DECIMALS, "amount")
  const fee = await readWithdrawalFee(venue.network.key, route.domain, env.rpc)
  if (fee > request.maxFee) {
    throw refusal(
      `Circle's forwarding fee to ${route.chain.name} is ${usd(fee)} (${fee} in USDC's smallest unit), more than the max_fee of ${usd(request.maxFee)} (${request.maxFee}). Raise max_fee, or try again later.`,
    )
  }
  if (units <= fee) {
    throw refusal(
      `The amount ${formatAmount(units, CCTP_USDC_DECIMALS)} USDC is not more than Circle's forwarding fee to ${route.chain.name}, ${usd(fee)}, which comes out of it, so nothing would arrive. Withdraw more.`,
    )
  }
  const unified = await readUnified(venue, user)
  const source = unified ? "spot" : "perp"
  const free = unified ? (await readSpotFree(venue, user, true))(USDC_TOKEN_INDEX) : await readPerpFree(venue, user)
  const amount = formatAmount(units, CCTP_USDC_DECIMALS)
  const needed = add(decimalOf(amount), BURN_COST)
  if (compareDecimals(needed, free) > 0) {
    throw shortOf(
      base,
      source,
      free,
      USDC_NAME,
      `the ${amount} USDC to withdraw and the 0.05 USDC the venue takes for running the burn`,
    )
  }
  const usdc = findToken(await readSpotTokens(venue), undefined)
  if (usdc === undefined) throw venue.unexpected(ANSWER.tokens)
  return {
    network: venue.network,
    sender,
    move: {
      kind: "withdraw",
      chain: route.chain,
      recipient,
      amount,
      source,
      maxFee: request.maxFee,
      arrives: formatAmount(units - fee, CCTP_USDC_DECIMALS),
    },
    action: {
      type: "sendToEvmWithData",
      amount,
      sourceDex: unified ? "spot" : "",
      destinationRecipient: recipient,
      destinationChainId: route.domain,
    },
    ledger: {
      kind: "withdraw",
      recipient,
      token: USDC_NAME,
      amount: String(parseAmount(amount, usdc.weiDecimals, "amount")),
    },
  }
}
