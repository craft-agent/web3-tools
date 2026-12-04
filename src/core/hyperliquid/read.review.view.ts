import { add, formatExact, subtract } from "./decimal"
import { ANSWER } from "./listing.shared"
import type { FillsResult } from "./read.fills.schema"
import { summaryOf } from "./read.fills.view"
import { isoExact } from "./read.history"
import { fundingSums } from "./read.payments"
import {
  REVIEW_MARKETS_CAP,
  type ReviewFunding,
  type ReviewLiquidations,
  type ReviewMarket,
  type ReviewResult,
} from "./read.review.schema"
import { byText, capped, largestFirst } from "./read.sort"
import { isSpotName } from "./resolve.perp"
import { cutText } from "./text"
import { decimalOf } from "./venue.decimal"
import type { FillAnswer } from "./venue.fills"
import type { PaymentAnswer } from "./venue.history"
import type { Venue } from "./venue"

type FillFigures = NonNullable<FillsResult["summary"]>

/** The figures of no fills at all. */
const NO_FILLS: FillFigures = {
  fills: 0,
  volume: "0",
  closed_pnl: "0",
  fees: [],
  builder_fees: [],
  taker_fills: 0,
  maker_fills: 0,
  coins: 0,
}

const SPOT_NET_REASON = "A spot pair's fees can be taken in either of its tokens, so no net is given."
const MANY_TOKENS_NET_REASON = "The market's fees are in more than one token, and nothing is converted between tokens."
const NO_FILLS_NET_REASON = "The market has no fills in what was read, so the token its figures are in is not known."

/** One coin's rows, and the figures its fills add up to. */
type Entry = {
  coin: string
  fills: FillAnswer[]
  payments: PaymentAnswer[]
  figures: FillFigures
}

/** `items` grouped by the coin `coinOf` names, in the order each coin is first seen. */
function groupByCoin<T>(items: readonly T[], coinOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const coin = coinOf(item)
    const group = groups.get(coin)
    if (group) group.push(item)
    else groups.set(coin, [item])
  }
  return groups
}

/**
 * The `net` of a market and, where it is null, why: closed PnL less fees plus funding, in the one token the fees are in.
 * `funding` is null for a spot pair.
 */
function netOf(figures: FillFigures, funding: ReviewFunding | null): Pick<ReviewMarket, "net" | "net_reason"> {
  if (funding === null) return { net: null, net_reason: SPOT_NET_REASON }
  const [fee, ...others] = figures.fees
  if (fee === undefined) return { net: null, net_reason: NO_FILLS_NET_REASON }
  if (others.length > 0) return { net: null, net_reason: MANY_TOKENS_NET_REASON }
  const amount = subtract(add(decimalOf(figures.closed_pnl), decimalOf(funding.net)), decimalOf(fee.amount))
  return { net: { amount: formatExact(amount), token: fee.token } }
}

/**
 * The fills that carry a liquidation, by whose it was: the reviewed account's (`user`, lower case, compared in lower
 * case), another account's, or one the fill does not name.
 */
function liquidationsOf(fills: readonly FillAnswer[], user: string): ReviewLiquidations {
  const counts = { of_account: 0, of_others: 0, unknown: 0 }
  for (const { liquidation } of fills) {
    if (!liquidation) continue
    if (liquidation.liquidatedUser === undefined) counts.unknown++
    else if (liquidation.liquidatedUser.toLowerCase() === user) counts.of_account++
    else counts.of_others++
  }
  return counts
}

function marketOf(entry: Entry, user: string): ReviewMarket {
  const { coin, fills, payments, figures } = entry
  const spot = isSpotName(coin)
  const funding = spot ? null : fundingSums(payments)
  const buys = fills.filter((fill) => fill.side === "B").length
  const first = fills[0]
  const last = fills[fills.length - 1]
  return {
    coin: cutText(coin),
    kind: spot ? "spot" : "perp",
    fills: figures.fills,
    buys,
    sells: figures.fills - buys,
    taker_fills: figures.taker_fills,
    maker_fills: figures.maker_fills,
    volume: figures.volume,
    closed_pnl: figures.closed_pnl,
    fees: figures.fees,
    builder_fees: figures.builder_fees,
    liquidations: liquidationsOf(fills, user),
    funding,
    ...netOf(figures, funding),
    first_fill: first ? isoExact(first.time) : null,
    last_fill: last ? isoExact(last.time) : null,
  }
}

/** The markets seen, as entries ordered by volume (largest first), those with funding payments only last, by name. */
function orderedEntries(fills: readonly FillAnswer[], payments: readonly PaymentAnswer[]): Entry[] {
  const byFills = groupByCoin(fills, (fill) => fill.coin)
  const byPayments = groupByCoin(payments, (payment) => payment.delta.coin)
  const coins = new Set([...byFills.keys(), ...byPayments.keys()])
  const entries = [...coins].map((coin) => {
    const own = byFills.get(coin) ?? []
    return { coin, fills: own, payments: byPayments.get(coin) ?? [], figures: summaryOf(own) ?? NO_FILLS }
  })
  return entries.sort(
    (a, b) =>
      Number(a.fills.length === 0) - Number(b.fills.length === 0) ||
      largestFirst(decimalOf(a.figures.volume), decimalOf(b.figures.volume)) ||
      byText(a.coin, b.coin),
  )
}

/**
 * The `markets` and `totals` of a review, from the fills and the funding payments it read. `payments` is null when the
 * review is of a spot pair and read none: the funding total is then null too. `user` is the reviewed address in lower
 * case, which tells a liquidation of the account from one it traded against.
 */
export function viewOf(
  venue: Venue,
  user: string,
  fills: readonly FillAnswer[],
  payments: readonly PaymentAnswer[] | null,
): Pick<ReviewResult, "markets" | "markets_omitted" | "totals"> {
  const entries = orderedEntries(fills, payments ?? [])
  if (entries.some((entry) => isSpotName(entry.coin) && entry.payments.length > 0)) {
    throw venue.unexpected(ANSWER.payments)
  }
  const { shown, omitted } = capped(entries, REVIEW_MARKETS_CAP)
  const all = summaryOf(fills) ?? NO_FILLS
  return {
    markets: shown.map((entry) => marketOf(entry, user)),
    markets_omitted: omitted,
    totals: {
      fills: all.fills,
      markets: entries.length,
      volume: all.volume,
      closed_pnl: all.closed_pnl,
      liquidations: liquidationsOf(fills, user),
      funding: payments === null ? null : fundingSums(payments),
      fees: all.fees,
      builder_fees: all.builder_fees,
    },
  }
}
