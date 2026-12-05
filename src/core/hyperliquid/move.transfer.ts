import { formatAmount, parseAmount } from "../amount"
import { CCTP_USDC_DECIMALS } from "../cctp/withdrawal-fee"
import { compareDecimals } from "./decimal"
import { ANSWER } from "./listing.shared"
import { findToken, readSpotTokens, USDC_NAME, USDC_TOKEN_INDEX } from "./listing.tokens"
import { readPerpFree, readSpotFree, readUnified } from "./move.funds"
import { shortOf, type MoveBase, type MovePlan } from "./move.plan"
import type { TransferRequest } from "./move.request"
import { refusal } from "./order.refusal"
import { decimalOf } from "./venue.decimal"

/** The decimals of a transfer: the perp balance holds USDC to 6 decimals. */
const TRANSFER_DECIMALS = CCTP_USDC_DECIMALS

/**
 * The transfer `request` asks for: USDC between the account's own spot and perp balances. An account that keeps one
 * balance for both (unified or portfolio margin) has nothing to move and is refused. The balance the USDC leaves must
 * hold the amount, with at most 6 decimals.
 */
export async function buildTransfer(request: TransferRequest, base: MoveBase): Promise<MovePlan> {
  const { env, sender, user } = base
  const { venue } = env
  const amount = formatAmount(parseAmount(request.amount, TRANSFER_DECIMALS, "amount"), TRANSFER_DECIMALS)
  if (await readUnified(venue, user)) {
    throw refusal(
      `${sender.address} keeps one balance for spot and perp on ${venue.network.name} (a unified or portfolio-margin account), so there is nothing to transfer between them.`,
    )
  }
  const toPerp = request.to === "perp"
  const source = toPerp ? "spot" : "perp"
  const free = toPerp ? (await readSpotFree(venue, user, false))(USDC_TOKEN_INDEX) : await readPerpFree(venue, user)
  if (compareDecimals(decimalOf(amount), free) > 0) {
    throw shortOf(base, source, free, USDC_NAME, `the ${amount} USDC to transfer`)
  }
  const usdc = findToken(await readSpotTokens(venue), undefined)
  if (usdc === undefined) throw venue.unexpected(ANSWER.tokens)
  return {
    network: venue.network,
    sender,
    move: { kind: "transfer", to: request.to, amount },
    action: { type: "usdClassTransfer", amount, toPerp },
    ledger: {
      kind: "transfer",
      recipient: sender.address,
      token: USDC_NAME,
      amount: String(parseAmount(amount, usdc.weiDecimals, "amount")),
    },
  }
}
