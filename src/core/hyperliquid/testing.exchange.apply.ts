import type { UserAction } from "./action"
import { add, compareDecimals, formatExact, subtract, type Decimal } from "./decimal"
import { USDC_TOKEN_INDEX } from "./listing.tokens"
import { NOTHING, OPENING_FEE } from "./move.amounts"
import type { FakeAccount } from "./testing.account"
import type { PostedMove } from "./testing.exchange.move"
import type { FakeNetworkState, FakeToken } from "./testing.state"
import { decimalOf } from "./venue.decimal"

/** What the venue says of an action a unified or portfolio-margin account may not sign. */
export const UNIFIED_DISABLED = "Action disabled when unified account is active"

/** What the venue says of a move that draws on more than the account has free. */
export const INSUFFICIENT_BALANCE = "Insufficient balance for the action."

/** What the venue says of a move of a token it does not list. */
export const UNKNOWN_TOKEN = "Unknown token."

/** What the venue says of a move of a token to a balance that holds USDC alone. */
export const NOT_USDC = "Only USDC is held in a perp balance."

/** What the venue says of a `usdSend` that opens an account with no more than the opening fee. */
export const OPENING_FEE_UNCOVERED = "The amount does not cover the fee for opening the destination's account."

/** A withdrawal the venue took: who signed it, how much from which balance, to which CCTP domain and recipient. */
export type FakeWithdrawal = {
  signer: string
  amount: string
  source: "perp" | "spot"
  domain: number
  recipient: string
  nonce: number
}

/** What applying a move comes to: the venue's sentence for refusing it, or what it took. */
export type MoveOutcome = { refusal: string } | { withdrawal?: FakeWithdrawal }

const NO_FEE = "0.0"

/** Where a move draws or pays: the account's perp balance (USDC alone) or its spot balance of a token. */
type Side = { free(): Decimal; move(delta: Decimal): void }

const negative = (value: Decimal): Decimal => ({ units: -value.units, scale: value.scale })

const covers = (free: Decimal, needed: Decimal): boolean => compareDecimals(free, needed) >= 0

function perpSide(account: FakeAccount): Side {
  return { free: () => account.perpFree(), move: (delta) => account.movePerp(delta) }
}

function spotSide(account: FakeAccount, token: number): Side {
  return { free: () => account.spotFree(token), move: (delta) => account.moveSpot(token, delta) }
}

/** The balance `dex` (`""` for the perp balance, `"spot"`) names for `token`, `undefined` for a token the perp balance does not hold. */
function sideOf(account: FakeAccount, dex: "" | "spot", token: FakeToken): Side | undefined {
  if (dex === "spot") return spotSide(account, token.index)
  return token.index === USDC_TOKEN_INDEX ? perpSide(account) : undefined
}

/** The token a `NAME:id` names, by its id. */
function tokenOf(state: FakeNetworkState, named: string): FakeToken | undefined {
  const id = named.slice(named.indexOf(":") + 1).toLowerCase()
  return state.tokens.find((token) => token.tokenId.toLowerCase() === id)
}

function isUnified(account: FakeAccount): boolean {
  return account.mode() === "unifiedAccount" || account.mode() === "portfolioMargin"
}

function transfer(
  account: FakeAccount,
  { amount, toPerp }: Extract<UserAction, { type: "usdClassTransfer" }>,
  now: number,
): MoveOutcome {
  const [from, to] = toPerp
    ? [spotSide(account, USDC_TOKEN_INDEX), perpSide(account)]
    : [perpSide(account), spotSide(account, USDC_TOKEN_INDEX)]
  const value = decimalOf(amount)
  if (!covers(from.free(), value)) return { refusal: INSUFFICIENT_BALANCE }
  from.move(negative(value))
  to.move(value)
  account.addLedgerUpdate({ time: now, delta: { type: "accountClassTransfer", usdc: formatExact(value), toPerp } })
  return {}
}

function withdraw(
  account: FakeAccount,
  signer: string,
  action: Extract<UserAction, { type: "sendToEvmWithData" }>,
  { nonce }: PostedMove,
  now: number,
): MoveOutcome {
  const source = action.sourceDex === "spot" ? spotSide(account, USDC_TOKEN_INDEX) : perpSide(account)
  const value = decimalOf(action.amount)
  if (!covers(source.free(), value)) return { refusal: INSUFFICIENT_BALANCE }
  source.move(negative(value))
  const amount = formatExact(value)
  account.addLedgerUpdate({ time: now, delta: { type: "withdraw", usdc: amount, nonce, fee: NO_FEE } })
  const { sourceDex, destinationChainId: domain, destinationRecipient: recipient } = action
  return { withdrawal: { signer, amount, source: sourceDex === "spot" ? "spot" : "perp", domain, recipient, nonce } }
}

/**
 * A send of `usdSend`, `spotSend` or `sendAsset` from `account`. A destination the venue has never seen is opened by it,
 * which costs 1 USDC: taken from the amount of an `usdSend`, and from the sender beside the amount for the others.
 * The sender is booked as `internalTransfer`, `spotTransfer` or `send` as the venue words them, and so is the
 * destination.
 */
function send(
  state: FakeNetworkState,
  account: FakeAccount,
  signer: string,
  action: Exclude<UserAction, { type: "usdClassTransfer" | "sendToEvmWithData" }>,
  { nonce }: PostedMove,
  now: number,
): MoveOutcome {
  const usdc = state.tokens.find((token) => token.index === USDC_TOKEN_INDEX)!
  const token = action.type === "usdSend" ? usdc : tokenOf(state, action.token)
  if (token === undefined) return { refusal: UNKNOWN_TOKEN }
  const destination = action.destination.toLowerCase()
  const opens = !state.accounts.knows(destination)
  const value = decimalOf(action.amount)
  const takenFromAmount = action.type === "usdSend" && opens
  if (takenFromAmount && compareDecimals(value, OPENING_FEE) <= 0) return { refusal: OPENING_FEE_UNCOVERED }
  const beside = opens && !takenFromAmount ? OPENING_FEE : NOTHING
  const sourceDex = action.type === "sendAsset" ? action.sourceDex : action.type === "usdSend" ? "" : "spot"
  const destinationDex = action.type === "sendAsset" ? action.destinationDex : action.type === "usdSend" ? "" : "spot"
  const from = sideOf(account, sourceDex, token)
  const fee = sideOf(account, sourceDex, usdc)
  if (from === undefined || fee === undefined || (destinationDex === "" && token.index !== USDC_TOKEN_INDEX)) {
    return { refusal: NOT_USDC }
  }
  const sameBalance = token.index === USDC_TOKEN_INDEX
  if (!covers(from.free(), sameBalance ? add(value, beside) : value)) return { refusal: INSUFFICIENT_BALANCE }
  if (!sameBalance && !covers(fee.free(), beside)) return { refusal: INSUFFICIENT_BALANCE }
  const received = state.account(destination)
  from.move(negative(value))
  fee.move(negative(beside))
  sideOf(received, destinationDex, token)!.move(takenFromAmount ? subtract(value, OPENING_FEE) : value)
  const amount = formatExact(value)
  const delta =
    action.type === "usdSend"
      ? { type: "internalTransfer", usdc: amount, user: signer, destination, fee: NO_FEE }
      : {
          type: action.type === "sendAsset" ? "send" : "spotTransfer",
          user: signer,
          destination,
          token: token.name,
          amount,
          usdcValue: amount,
          fee: NO_FEE,
          nativeTokenFee: NO_FEE,
          nonce,
          feeToken: usdc.name,
          ...(action.type === "sendAsset" ? { sourceDex, destinationDex } : {}),
        }
  account.addLedgerUpdate({ time: now, delta })
  received.addLedgerUpdate({ time: now, delta })
  return {}
}

/**
 * Applies the move `posted` to the account `signer` as the venue does, or refuses it with a sentence and changes
 * nothing. A unified or portfolio-margin account may not `usdSend`, `spotSend` or `usdClassTransfer`. Each applied move
 * is booked in the ledgers it concerns, in the shape the read tool's schema reads: `internalTransfer`, `spotTransfer`,
 * `send`, `accountClassTransfer` and `withdraw`.
 */
export function applyMove(state: FakeNetworkState, signer: string, posted: PostedMove, now: number): MoveOutcome {
  const account = state.account(signer)
  const { action } = posted
  if (action.type !== "sendAsset" && action.type !== "sendToEvmWithData" && isUnified(account)) {
    return { refusal: UNIFIED_DISABLED }
  }
  if (action.type === "usdClassTransfer") return transfer(account, action, now)
  if (action.type === "sendToEvmWithData") return withdraw(account, signer, action, posted, now)
  return send(state, account, signer, action, posted, now)
}
