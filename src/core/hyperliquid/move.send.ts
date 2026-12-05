import { formatAmount, parseAmount } from "../amount"
import { ToolError } from "../errors"
import type { UserAction } from "./action"
import { add, compareDecimals } from "./decimal"
import { ANSWER } from "./listing.shared"
import { findToken, readSpotTokens, USDC_NAME, USDC_TOKEN_INDEX, type SpotToken } from "./listing.tokens"
import { NOTHING, OPENING_FEE } from "./move.amounts"
import { readHasAccount, readPerpFree, readSpotFree, readUnified, type SpotFree } from "./move.funds"
import { MAX_AMOUNT_DECIMALS, shortOf, type MoveBase, type MovePlan, type SendMove } from "./move.plan"
import { evmAddressOf, refuseDeadEnd, type SendRequest } from "./move.request"
import { refusal } from "./order.refusal"
import { decimalOf } from "./venue.decimal"

/** Refuses a destination no send can mean: the zero address, the sender itself and the venue's old bridge. */
function refuseUnsendable(recipient: string, sender: string): void {
  refuseDeadEnd(recipient)
  if (recipient.toLowerCase() === sender.toLowerCase()) {
    throw refusal("The recipient is the sending wallet itself; a send to oneself moves nothing.")
  }
}

/** The token the request names, found by its id in the spot listing (`not_found` when it holds none), or USDC. */
function tokenOf(tokens: readonly SpotToken[], { tokenId }: SendRequest, { env }: MoveBase): SpotToken {
  const { venue } = env
  const found = findToken(tokens, tokenId)
  if (found !== undefined) return found
  if (tokenId === undefined) throw venue.unexpected(ANSWER.tokens)
  throw new ToolError(
    "not_found",
    `${venue.network.name}'s spot listing has no token with the id ${tokenId}; web3_hyperliquid_read method spots lists the tokens.`,
  )
}

/** How a token is named where a figure of it is: USDC, or the token by its id, since a name is chosen by whoever deployed it. */
function labelOf({ index, tokenId }: SpotToken): string {
  return index === USDC_TOKEN_INDEX ? USDC_NAME : `of the token ${tokenId}`
}

/**
 * Refuses a send the balances cannot pay. What a new account's opening fee takes comes out of the amount of a USDC send
 * from the perp balance, which must then be more than it; beside the amount of any other, as 1 USDC of the same balance
 * for a USDC send and of the spot balance's USDC for a token.
 */
function checkFunds(base: MoveBase, move: SendMove, free: SpotFree): void {
  const { token, source, opens } = move
  const amount = decimalOf(move.amount)
  if (opens === "from" && compareDecimals(amount, OPENING_FEE) <= 0) {
    throw refusal(
      "The recipient has no account on this network, and opening it costs 1 USDC, taken from the amount of a USDC send from the perp balance, so the amount must be more than 1.",
    )
  }
  const beside = opens === "beside" ? OPENING_FEE : NOTHING
  const isUsdc = token.index === USDC_TOKEN_INDEX
  const held = free(token.index)
  const sent = `the ${move.amount} ${labelOf(token)} to send`
  const opening = "the 1 USDC beside it for opening the recipient's account"
  if (compareDecimals(isUsdc ? add(amount, beside) : amount, held) > 0) {
    throw shortOf(base, source, held, labelOf(token), opens === "beside" ? `${sent} and ${opening}` : sent)
  }
  const usdc = free(USDC_TOKEN_INDEX)
  if (!isUsdc && compareDecimals(beside, usdc) > 0) throw shortOf(base, source, usdc, USDC_NAME, opening)
}

/** The action a send signs: `usdSend` for USDC from a standard account, `spotSend` for a token from one, `sendAsset` from a unified account's one balance. */
function actionOf({ recipient, token, amount, source }: SendMove, unified: boolean): UserAction {
  const named = `${token.name}:${token.tokenId}`
  if (unified) {
    const destinationDex = token.index === USDC_TOKEN_INDEX ? "" : "spot"
    return { type: "sendAsset", destination: recipient, sourceDex: "spot", destinationDex, token: named, amount }
  }
  return source === "perp"
    ? { type: "usdSend", destination: recipient, amount }
    : { type: "spotSend", destination: recipient, token: named, amount }
}

/**
 * The send `request` asks for. The recipient must be a 0x address other than the sender, the zero address and the
 * old bridge; the token is USDC or one the spot listing holds by its id, and the amount has at most its decimals and
 * 8. The account's mode, whether the recipient has an account and the balances decide the action (see `actionOf`)
 * and what must be free (see `checkFunds`).
 */
export async function buildSend(request: SendRequest, base: MoveBase): Promise<MovePlan> {
  const { env, sender, user } = base
  const { venue } = env
  const recipient = evmAddressOf(request.to, "recipient")
  refuseUnsendable(recipient, sender.address)
  const token = tokenOf(await readSpotTokens(venue), request, base)
  const decimals = Math.min(token.weiDecimals, MAX_AMOUNT_DECIMALS)
  const amount = formatAmount(parseAmount(request.amount, decimals, "amount"), decimals)
  const unified = await readUnified(venue, user)
  const isUsdc = token.index === USDC_TOKEN_INDEX
  const source = !unified && isUsdc ? "perp" : "spot"
  const hasAccount = await readHasAccount(venue, recipient)
  const opens = hasAccount ? null : source === "perp" ? "from" : "beside"
  const move: SendMove = { kind: "send", recipient, token, amount, source, opens }
  const perpFree = source === "perp" ? await readPerpFree(venue, user) : NOTHING
  checkFunds(base, move, source === "perp" ? () => perpFree : await readSpotFree(venue, user, unified))
  return {
    network: venue.network,
    sender,
    move,
    action: actionOf(move, unified),
    ledger: {
      kind: "send",
      recipient,
      token: isUsdc ? USDC_NAME : token.tokenId,
      amount: String(parseAmount(amount, token.weiDecimals, "amount")),
    },
  }
}
