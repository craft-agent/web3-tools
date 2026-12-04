import { add, formatExact, multiply, sum, type Decimal } from "./decimal"
import { asAddress } from "./listing.shared"
import type { FillRow, FillsResult } from "./read.fills.schema"
import { isoExact } from "./read.history"
import { byText } from "./read.sort"
import { cutText } from "./text"
import { decimalOf, isZeroFigure } from "./venue.decimal"
import type { FillAnswer } from "./venue.fills"

type Extra = FillsResult["extras"][number]

/** The fill's notional: its price times its size, exact. */
function notionalOf(fill: FillAnswer): Decimal {
  return multiply(decimalOf(fill.px), decimalOf(fill.sz))
}

/** The result's row of `fill`, in the order of `FILL_COLUMNS`; the venue's words are cut where a stranger chose them. */
export function fillRow(fill: FillAnswer): FillRow {
  return [
    isoExact(fill.time),
    cutText(fill.coin),
    fill.side === "B" ? "buy" : "sell",
    cutText(fill.dir),
    fill.px,
    fill.sz,
    formatExact(notionalOf(fill)),
    fill.fee,
    cutText(fill.feeToken),
    fill.closedPnl,
    fill.startPosition,
    fill.crossed,
    fill.oid,
    fill.tid,
    fill.cloid ?? null,
    cutText(fill.hash),
  ]
}

/** The builder fee `fill` carries as the venue wrote it; null when it has none or it is zero. */
function builderFeeOf(fill: FillAnswer): string | null {
  return fill.builderFee === undefined || fill.builderFee === null || isZeroFigure(fill.builderFee)
    ? null
    : fill.builderFee
}

/** What `fill` carries beyond a row (a builder fee that is not zero, a liquidation, a TWAP), or null when it carries none. */
function extraOf(fill: FillAnswer, row: number): Extra | null {
  const extra: Extra = { row }
  const builderFee = builderFeeOf(fill)
  if (builderFee !== null) extra.builder_fee = builderFee
  if (fill.liquidation) {
    const user = fill.liquidation.liquidatedUser
    extra.liquidation = {
      mark: fill.liquidation.markPx,
      method: cutText(fill.liquidation.method),
      liquidated_user: user === undefined ? null : (asAddress(user) ?? cutText(user)),
    }
  }
  if (fill.twapId !== undefined && fill.twapId !== null) extra.twap_id = fill.twapId
  return Object.keys(extra).length > 1 ? extra : null
}

/** The extras of the page's `fills`, by the index of their row; a fill with none has no entry. */
export function extrasOf(fills: readonly FillAnswer[]): Extra[] {
  return fills.flatMap((fill, index) => extraOf(fill, index) ?? [])
}

/** `amounts` summed for each token, A to Z by token, exact. */
function sumByToken(amounts: readonly { token: string; amount: Decimal }[]): { token: string; amount: string }[] {
  const totals = new Map<string, Decimal>()
  for (const { token, amount } of amounts) totals.set(token, add(totals.get(token) ?? { units: 0n, scale: 0 }, amount))
  return [...totals].sort(([a], [b]) => byText(a, b)).map(([token, amount]) => ({ token, amount: formatExact(amount) }))
}

/** The summary of the page's `fills`; null when there are none. */
export function summaryOf(fills: readonly FillAnswer[]): FillsResult["summary"] {
  if (fills.length === 0) return null
  const takers = fills.filter((fill) => fill.crossed).length
  const builder = fills.flatMap((fill) => {
    const fee = builderFeeOf(fill)
    return fee === null ? [] : [{ token: cutText(fill.feeToken), amount: decimalOf(fee) }]
  })
  return {
    fills: fills.length,
    volume: formatExact(sum(fills.map(notionalOf))),
    closed_pnl: formatExact(sum(fills.map((fill) => decimalOf(fill.closedPnl)))),
    fees: sumByToken(fills.map((fill) => ({ token: cutText(fill.feeToken), amount: decimalOf(fill.fee) }))),
    builder_fees: sumByToken(builder),
    taker_fills: takers,
    maker_fills: fills.length - takers,
    coins: new Set(fills.map((fill) => fill.coin)).size,
  }
}
