import { checkTriggerSide, oppositeSide } from "./order.legs"
import { checkBand } from "./order.prices"
import { refusal } from "./order.refusal"
import type { ReducePlan } from "./reduce.build"
import { decimalOf } from "./venue.decimal"

/**
 * The refusals that read the market's prices, which the plan took from the listing when it was built. A `close` needs
 * a mid (without one its worst price cannot be checked) and a worst price at the mid or up to 5% beyond it, on the
 * side where it can fill: a buy's from the mid up, a sell's from the mid down. The legs of a `tpsl` must not trigger
 * at once against the mark price (the mid where there is none): a long's take-profit above it and stop-loss below it,
 * a short's the other way round. A `limit` reduce reads no price. `invalid_argument` when the plan fails; under the
 * ledger's lock the same failure is `stale`.
 */
export function checkReducePrices(plan: ReducePlan): void {
  const { market, network, kind, side, price, legs, position } = plan
  const { mid, mark } = plan.prices
  if (kind === "close" && price !== null) {
    if (mid === null) {
      throw refusal(
        `${market.coin} has no mid price on ${network.name} now, so a close's worst price cannot be checked; place a reduce-only limit order or try again later.`,
      )
    }
    checkBand({ side, price }, mid)
  }
  if (kind !== "tpsl") return
  const reference = mark ?? mid
  if (reference === null) {
    throw refusal(
      `${market.coin} has no mark or mid price on ${network.name} now, so a take profit and a stop loss cannot be checked against it; try again later.`,
    )
  }
  for (const { kind: leg, trigger } of legs) {
    checkTriggerSide(
      oppositeSide(side),
      leg,
      decimalOf(trigger),
      reference,
      mark === null ? "mid price" : "mark price",
      `The \`${leg}\` of a ${side} that reduces a ${position.direction}`,
    )
  }
}
