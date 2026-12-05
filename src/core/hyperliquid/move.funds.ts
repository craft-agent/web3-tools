import { compareDecimals, subtract, sum, type Decimal } from "./decimal"
import { ANSWER } from "./listing.shared"
import { modeView, readRole } from "./read.account.identity"
import { readPerpState } from "./read.account.perps"
import { spotStateAnswer, userAbstractionAnswer } from "./venue.account"
import { decimalOf } from "./venue.decimal"
import type { Venue } from "./venue"

/** The role the venue gives an address it has never seen. */
const MISSING_ROLE = "missing"

/** What is free of a spot token, by the token's index: its balances' totals less their holds, held to what the venue says is available after maintenance where it says. */
export type SpotFree = (token: number) => Decimal

/** Whether the account keeps one balance for spot and perp (a unified or portfolio-margin account), by the venue's word for its mode (`userAbstraction`). */
export async function readUnified(venue: Venue, user: string): Promise<boolean> {
  const word = await venue.info({ type: "userAbstraction", user }, userAbstractionAnswer, ANSWER.mode)
  return modeView(word).unified
}

/** Whether the venue has an account at `address` (any role but `missing`): a send to one that has none opens it. */
export async function readHasAccount(venue: Venue, address: string): Promise<boolean> {
  return (await readRole(venue, address.toLowerCase())).kind !== MISSING_ROLE
}

/** What the venue's own dex lets `user` withdraw: the perp balance a standard account draws on. */
export async function readPerpFree(venue: Venue, user: string): Promise<Decimal> {
  return decimalOf((await readPerpState(venue, user, null)).withdrawable)
}

/**
 * The spot balances of `user` as what is free of a token. A token the account holds none of has nothing free. For a
 * unified account, where the figure of what is available of a token after maintenance is given, what is free is no more
 * than it: the account's other positions hold margin against the same balance.
 */
export async function readSpotFree(venue: Venue, user: string, unified: boolean): Promise<SpotFree> {
  const state = await venue.info({ type: "spotClearinghouseState", user }, spotStateAnswer, ANSWER.balances)
  const caps = new Map(unified ? (state.tokenToAvailableAfterMaintenance ?? []) : [])
  return (token) => {
    const held = state.balances
      .filter((balance) => balance.token === token)
      .map((balance) => subtract(decimalOf(balance.total), decimalOf(balance.hold)))
    const free = sum(held)
    const cap = caps.get(token)
    return cap !== undefined && compareDecimals(decimalOf(cap), free) < 0 ? decimalOf(cap) : free
  }
}
