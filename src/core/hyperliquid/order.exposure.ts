import { ceilToNumber } from "../write/bounds"
import { absolute, ceilWhole, compareDecimals, multiply, sum, type Decimal } from "./decimal"
import { ANSWER } from "./listing.shared"
import type { OrderPlan } from "./order.build"
import { readPerpState } from "./read.account.perps"
import { isSpotName } from "./resolve.perp"
import { activeAssetAnswer } from "./venue.account"
import { decimalOf } from "./venue.decimal"
import { openOrdersAnswer } from "./venue.orders"
import type { InfoRequest, Venue } from "./venue"

/** `value` as a whole number that is never below it, which a grant's `max` bound reads. */
export function wholeUnits(value: Decimal): number {
  return ceilToNumber(ceilWhole(value))
}

function higher(a: Decimal, b: Decimal): Decimal {
  return compareDecimals(a, b) >= 0 ? a : b
}

/**
 * What the order could cost, in its quote token and not yet rounded: its size times the higher of its own price and
 * the market's (the mark, or the mid where the market has no mark; the order's own price where it has neither). A
 * sell below the market fills at the market, so the bound must hold for that; a buy above it pays its own price.
 */
export function orderWorth({ size, price, prices }: Pick<OrderPlan, "size" | "price" | "prices">): Decimal {
  const own = decimalOf(price)
  const market = prices.mark ?? prices.mid
  return multiply(decimalOf(size), market === null ? own : higher(own, market))
}

/**
 * The leverage the account has set on `coin`, cross or isolated, as `activeAssetData` gives it with or without a
 * position. One request.
 */
export async function readLeverage(venue: Venue, user: string, coin: string): Promise<number> {
  const answer = await venue.info({ type: "activeAssetData", user, coin }, activeAssetAnswer, ANSWER.leverage)
  return answer.leverage.value
}

/**
 * What the account holds on one dex, in the dex's collateral token and not yet rounded: the absolute value of each of
 * its positions (`clearinghouseState`) plus each of its open orders that is not reduce-only (`frontendOpenOrders`) at
 * its size times the higher of its limit price and, for a trigger order, its trigger price. Whoever opened them, since
 * the account is what is bounded. The own dex's open orders hold the spot orders too, which are no part of a perp's
 * exposure and are left out. The open order with the id `except` is left out too, for a modify that replaces it. Two
 * requests.
 */
export async function readHeldExposure(
  venue: Venue,
  user: string,
  dex: string | null,
  except?: number,
): Promise<Decimal> {
  const request: InfoRequest =
    dex === null ? { type: "frontendOpenOrders", user } : { type: "frontendOpenOrders", user, dex }
  const [state, orders] = await Promise.all([
    readPerpState(venue, user, dex),
    venue.info(request, openOrdersAnswer, ANSWER.openOrders),
  ])
  const positions = state.assetPositions.map(({ position }) => absolute(decimalOf(position.positionValue)))
  const resting = orders
    .filter((order) => !order.reduceOnly && !isSpotName(order.coin) && order.oid !== except)
    .map((order) => {
      const limit = decimalOf(order.limitPx)
      return multiply(decimalOf(order.sz), order.isTrigger ? higher(limit, decimalOf(order.triggerPx)) : limit)
    })
  return sum([...positions, ...resting])
}
