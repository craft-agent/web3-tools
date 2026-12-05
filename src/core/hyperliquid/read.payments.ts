import { ToolError } from "../errors"
import { parseEvmAddress } from "../evm/address"
import { assertHistoryFilters, decodeHistoryCursor } from "./cursor"
import { absolute, add, compareDecimals, formatExact, sum, type Decimal } from "./decimal"
import { ANSWER } from "./listing.shared"
import { PAYMENT_COLUMNS, type PaymentsResult } from "./read.payments.schema"
import { historyFields, historyWindow, isoExact, readForward } from "./read.history"
import { SUMMARY_LIST_CAP } from "./read.history.schema"
import { byText, capped } from "./read.sort"
import { DAY_MS, PAGE_DEFAULT_LIMIT, type Bounds } from "./read.window"
import { resolveMarket } from "./resolve"
import { cutText } from "./text"
import { decimalOf } from "./venue.decimal"
import { paymentsAnswer, type PaymentAnswer } from "./venue.history"
import type { InfoRequest, Venue } from "./venue"

/** The arguments `payments` takes besides the network, as the tool checked their shapes. */
export type PaymentsParams = {
  address: string
  coin?: string
  dex?: string
  start?: string
  end?: string
  limit?: number
  cursor?: string
}

/** The request for the funding payments of the window from `bounds`, both ends inclusive. */
export function fundingRequestOf(user: string, bounds: Bounds): InfoRequest {
  return { type: "userFunding", user, startTime: bounds.from, endTime: bounds.to }
}

type ByCoin = NonNullable<PaymentsResult["summary"]>["by_coin"]

function rowOf({ time, delta }: PaymentAnswer): PaymentsResult["rows"][number] {
  return [isoExact(time), cutText(delta.coin), delta.usdc, delta.szi, delta.fundingRate, delta.nSamples ?? null]
}

/** Each coin's net and count, the largest absolute net first (a tie by name), at most {@link SUMMARY_LIST_CAP}. */
function byCoin(payments: readonly PaymentAnswer[]): { shown: ByCoin; omitted: number } {
  const totals = new Map<string, { net: Decimal; payments: number }>()
  for (const { delta } of payments) {
    const total = totals.get(delta.coin) ?? { net: { units: 0n, scale: 0 }, payments: 0 }
    totals.set(delta.coin, { net: add(total.net, decimalOf(delta.usdc)), payments: total.payments + 1 })
  }
  const ordered = [...totals]
    .map(([coin, total]) => ({ coin, ...total }))
    .sort((a, b) => compareDecimals(absolute(b.net), absolute(a.net)) || byText(a.coin, b.coin))
  const { shown, omitted } = capped(ordered, SUMMARY_LIST_CAP)
  return {
    shown: shown.map(({ coin, net, payments: count }) => ({
      coin: cutText(coin),
      net: formatExact(net),
      payments: count,
    })),
    omitted,
  }
}

/** The payments counted and their amounts summed, exact: the net, what the account paid (below 0) and what it received. */
export function fundingSums(payments: readonly PaymentAnswer[]) {
  const amounts = payments.map(({ delta }) => decimalOf(delta.usdc))
  return {
    payments: payments.length,
    net: formatExact(sum(amounts)),
    paid: formatExact(sum(amounts.filter((amount) => amount.units < 0n))),
    received: formatExact(sum(amounts.filter((amount) => amount.units > 0n))),
  }
}

function summaryOf(payments: readonly PaymentAnswer[]): PaymentsResult["summary"] {
  if (payments.length === 0) return null
  const coins = byCoin(payments)
  return {
    ...fundingSums(payments),
    by_coin: coins.shown,
    by_coin_omitted: coins.omitted,
  }
}

/**
 * The funding an account itself paid and received, from `userFunding` (every dex's rows in one list), paged forward and
 * oldest first ({@link readForward}): `limit` rows (100 by default) of the window, which is `start` (24 hours before
 * `end` by default) to `end` (now by default). `coin`, a perp (`dex` only as part of naming it), keeps that market's
 * payments; a spot pair is `invalid_argument`, since spot has no funding. An amount is signed as the venue gives it:
 * negative is paid by the account. A row that is not a funding payment is an unexpected answer.
 */
export async function readPayments(venue: Venue, params: PaymentsParams): Promise<PaymentsResult> {
  const network = venue.network.key
  const address = parseEvmAddress(params.address)
  const user = address.toLowerCase()
  if (params.dex !== undefined && params.coin === undefined) {
    throw new ToolError(
      "invalid_argument",
      "`dex` only names a `coin`; leave it out to read the payments of every perp.",
    )
  }
  const cursor =
    params.cursor === undefined
      ? null
      : decodeHistoryCursor(params.cursor, { method: "payments", network, address: user })
  const window = historyWindow(params, cursor, DAY_MS, venue.now())
  const market = params.coin === undefined ? null : await resolveMarket(venue, params.coin, params.dex)
  if (market?.kind === "spot") {
    throw new ToolError("invalid_argument", "A spot pair has no funding payments; name a perp, or leave `coin` out.")
  }
  const coin = market?.coin ?? null
  if (cursor) assertHistoryFilters(cursor, { coin, aggregate: false })
  const page = await readForward<PaymentAnswer>({
    venue,
    what: ANSWER.payments,
    window,
    cursor,
    limit: params.limit ?? PAGE_DEFAULT_LIMIT,
    belongs: { method: "payments", network, address: user, coin, aggregate: false },
    fetch: (bounds) => venue.info(fundingRequestOf(user, bounds), paymentsAnswer, ANSWER.payments),
    keep: coin === null ? undefined : ({ delta }) => delta.coin === coin,
  })
  return {
    network,
    address,
    ...historyFields(window, page.rows, page.nextCursor),
    ...(coin === null ? {} : { rows_scanned: page.scanned }),
    columns: [...PAYMENT_COLUMNS],
    rows: page.rows.map(rowOf),
    summary: summaryOf(page.rows),
  }
}
