import { PERCENT, formatDecimal, times } from "./decimal"
import { ANSWER, marketNamesFit } from "./listing.shared"
import type { PerpView, PositionView } from "./read.account.schema"
import { cutText } from "./text"
import { perpStateAnswer, type PerpStateAnswer, type PositionAnswer } from "./venue.account"
import { decimalOf, isZeroFigure } from "./venue.decimal"
import type { InfoRequest, Venue } from "./venue"

/** The fraction digits a return on equity in percent is shown to. */
const PERCENT_DECIMALS = 2

/** A sign at the start of a figure. */
const SIGN = /^[+-]/

/** One dex of the perp state: its place in the venue's list and its name, `null` for the venue's own dex. */
export type DexRef = PerpView["dex"]

/**
 * One dex's account state (`clearinghouseState`, the own dex's for `null`). The venue answers one dex a request. A
 * position of size 0 is unexpected, and so is one whose coin does not carry its dex's prefix (or carries one on the own
 * dex), since the state would then belong to another dex.
 */
export async function readPerpState(venue: Venue, user: string, dex: string | null): Promise<PerpStateAnswer> {
  const request: InfoRequest =
    dex === null ? { type: "clearinghouseState", user } : { type: "clearinghouseState", user, dex }
  const state = await venue.info(request, perpStateAnswer, ANSWER.state)
  const positions = state.assetPositions.map(({ position }) => position)
  const named = positions.map(({ coin }) => ({ name: coin }))
  if (!marketNamesFit(dex, named) || positions.some((position) => isZeroFigure(position.szi))) {
    throw venue.unexpected(ANSWER.state)
  }
  return state
}

function positionView(position: PositionAnswer): PositionView {
  const { leverage } = position
  return {
    coin: cutText(position.coin),
    side: position.szi.startsWith("-") ? "short" : "long",
    size: position.szi.replace(SIGN, ""),
    entry: position.entryPx,
    value: position.positionValue,
    unrealized_pnl: position.unrealizedPnl,
    return_on_equity_pct: formatDecimal(times(decimalOf(position.returnOnEquity), PERCENT), PERCENT_DECIMALS),
    leverage: {
      type: leverage.type,
      value: leverage.value,
      raw_usd: leverage.type === "isolated" ? (leverage.rawUsd ?? null) : null,
    },
    liquidation: position.liquidationPx,
    margin_used: position.marginUsed,
    max_leverage: position.maxLeverage,
    funding: {
      all_time: position.cumFunding.allTime,
      since_open: position.cumFunding.sinceOpen,
      since_change: position.cumFunding.sinceChange,
    },
  }
}

/**
 * The entry of one dex for the result, or `null` when the dex holds nothing: no position and no margin used, and,
 * unless the account is unified, no account value. A unified account's dex account value and withdrawable are not
 * meaningful, so they are `null` and do not decide.
 */
export function perpView(dex: DexRef, state: PerpStateAnswer, unified: boolean): PerpView | null {
  const { marginSummary, crossMarginSummary } = state
  const holdsValue = !unified && !isZeroFigure(marginSummary.accountValue)
  const holdsMargin = !isZeroFigure(marginSummary.totalMarginUsed) || !isZeroFigure(crossMarginSummary.totalMarginUsed)
  if (state.assetPositions.length === 0 && !holdsValue && !holdsMargin) return null
  return {
    dex: { index: dex.index, name: dex.name && cutText(dex.name) },
    account_value: unified ? null : marginSummary.accountValue,
    withdrawable: unified ? null : state.withdrawable,
    position_notional: marginSummary.totalNtlPos,
    margin_used: marginSummary.totalMarginUsed,
    raw_usd: marginSummary.totalRawUsd,
    cross: {
      account_value: unified ? null : crossMarginSummary.accountValue,
      position_notional: crossMarginSummary.totalNtlPos,
      margin_used: crossMarginSummary.totalMarginUsed,
      maintenance_margin: state.crossMaintenanceMarginUsed,
    },
    positions: state.assetPositions.map(({ position }) => positionView(position)),
  }
}

/** `entries` with at most `limit` positions in all, taken in order, and how many that left out. */
export function capPositions(entries: readonly PerpView[], limit: number): { perps: PerpView[]; omitted: number } {
  let left = limit
  let omitted = 0
  const perps = entries.map((entry) => {
    const shown = entry.positions.slice(0, left)
    left -= shown.length
    omitted += entry.positions.length - shown.length
    return { ...entry, positions: shown }
  })
  return { perps, omitted }
}
