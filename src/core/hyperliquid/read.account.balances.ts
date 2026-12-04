import { formatExact, subtract } from "./decimal"
import type { AccountResult } from "./read.account.schema"
import { capped } from "./read.sort"
import { cutText } from "./text"
import type { SpotBalanceAnswer } from "./venue.account"
import { decimalOf, isZeroFigure } from "./venue.decimal"

type BalancesView = Pick<AccountResult, "balances" | "balances_zero" | "balances_omitted">

/**
 * The spot balances in the venue's order, since amounts of different tokens are not one unit and no order ranks
 * them. A balance whose total and hold are both 0 is left out and counted; of the rest at most `limit` are listed.
 * `available` is the total less the hold, exact.
 */
export function balancesView(balances: readonly SpotBalanceAnswer[], limit: number): BalancesView {
  const held = balances.filter((balance) => !isZeroFigure(balance.total) || !isZeroFigure(balance.hold))
  const { shown, omitted } = capped(held, limit)
  return {
    balances: shown.map((balance) => ({
      coin: cutText(balance.coin),
      token: balance.token ?? null,
      total: balance.total,
      hold: balance.hold,
      available: formatExact(subtract(decimalOf(balance.total), decimalOf(balance.hold))),
      entry_notional: balance.entryNtl,
    })),
    balances_zero: balances.length - held.length,
    balances_omitted: omitted,
  }
}
