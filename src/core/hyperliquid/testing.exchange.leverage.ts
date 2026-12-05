import { z } from "zod"
import type { FakeHttpAnswer } from "../http/testing"
import { compareDecimals, formatExact, type Decimal } from "./decimal"
import type { FakeAccount } from "./testing.account"
import { perpOf } from "./testing.exchange.order"
import type { FakeMarket, FakeNetworkState } from "./testing.state"
import { decimalOf } from "./venue.decimal"

/** What the venue says of a leverage above what the market takes. */
export const LEVERAGE_ABOVE_MAXIMUM = "Invalid leverage: it is above the maximum leverage of the asset."
/** What the venue says of cross leverage on a market that is isolated only. */
export const CROSS_NOT_ALLOWED = "Cross margin is not allowed for this asset."
/** What the venue says of a leverage or margin change of an asset it does not list as a perp. */
export const NOT_A_PERP = "Invalid asset: it is not a perp."
/** What the venue says of a margin change of a position that is not isolated, or not there. */
export const NOT_ISOLATED = "Cannot change the isolated margin: the position is not isolated."
/** What the venue says of a removal of more margin than the position holds. */
export const MARGIN_TOO_LOW = "Cannot remove more isolated margin than the position holds."

/** The millionths a margin change counts in. */
const MILLIONTH_SCALE = 6

const leverageChange = z.looseObject({
  type: z.literal("updateLeverage"),
  asset: z.number().int(),
  isCross: z.boolean(),
  leverage: z.number().int(),
})

const marginChange = z.looseObject({
  type: z.literal("updateIsolatedMargin"),
  asset: z.number().int(),
  isBuy: z.boolean(),
  ntli: z.number().int(),
})

const change = z.discriminatedUnion("type", [leverageChange, marginChange])

/** A leverage or margin change as the venue's wire writes it. */
export type WireLeverageChange = z.output<typeof change>

/** Whether `action` is of a kind that `readLeverageChange` reads. */
export function isLeverageChange({ type }: Record<string, unknown>): boolean {
  return type === "updateLeverage" || type === "updateIsolatedMargin"
}

/** The leverage or margin change `action` holds as the venue reads it; `undefined` when it cannot. */
export function readLeverageChange(action: Record<string, unknown>): WireLeverageChange | undefined {
  const parsed = change.safeParse(action)
  return parsed.success ? parsed.data : undefined
}

function venueError(response: string): FakeHttpAnswer {
  return { json: { status: "err", response } }
}

const DONE: FakeHttpAnswer = { json: { status: "ok", response: { type: "default" } } }

/** Whether the market takes no cross leverage, by the venue's own words for it. */
function isolatedOnly({ onlyIsolated, marginMode }: FakeMarket): boolean {
  return onlyIsolated === true || marginMode === "noCross" || marginMode === "strictIsolated"
}

/** The margin `ntli` millionths stand for, signed. */
function millionths(ntli: number): Decimal {
  return { units: BigInt(ntli), scale: MILLIONTH_SCALE }
}

/**
 * The venue's answer to a leverage or margin change, which it takes whole or refuses whole with a sentence as the
 * action's own `err`. A leverage is held to the market's maximum and cross to a market that takes it, and then it is
 * what `activeAssetData` and the account's position report. A margin change needs an isolated position and moves its
 * margin; a removal of more than it holds is refused.
 */
export function changeLeverage(
  state: FakeNetworkState,
  account: FakeAccount,
  action: WireLeverageChange,
): FakeHttpAnswer {
  const perp = perpOf(state, action.asset)
  if (!perp) return venueError(NOT_A_PERP)
  const { market } = perp
  if (action.type === "updateLeverage") {
    if (action.leverage > market.maxLeverage) return venueError(LEVERAGE_ABOVE_MAXIMUM)
    if (action.isCross && isolatedOnly(market)) return venueError(CROSS_NOT_ALLOWED)
    account.applyLeverage(market.name, { type: action.isCross ? "cross" : "isolated", value: action.leverage })
    return DONE
  }
  const held = account.isolatedMargin(market.name)
  if (held === undefined) return venueError(NOT_ISOLATED)
  const delta = formatExact(millionths(action.ntli))
  if (action.ntli < 0 && compareDecimals(millionths(-action.ntli), decimalOf(held)) > 0) {
    return venueError(MARGIN_TOO_LOW)
  }
  account.moveIsolatedMargin(market.name, delta)
  return DONE
}
