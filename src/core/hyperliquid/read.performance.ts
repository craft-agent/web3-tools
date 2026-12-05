import { parseEvmAddress } from "../evm/address"
import { compareDecimals, formatExact, subtract } from "./decimal"
import { ANSWER, indexed } from "./listing.shared"
import { isoExact } from "./read.history"
import {
  HISTORY_COLUMNS,
  HISTORY_ROWS_CAP,
  PERIODS,
  PERIOD_NAMES,
  type Period,
  type PerformanceResult,
  type PeriodSummary,
} from "./read.performance.schema"
import { cutText } from "./text"
import { decimalOf } from "./venue.decimal"
import { portfolioAnswer, type PeriodAnswer } from "./venue.portfolio"
import type { Venue } from "./venue"

/** The arguments `performance` takes besides the network, as the tool checked their shapes. */
export type PerformanceParams = { address: string; period?: Period }

/** A point of a period with both series' figures, joined by its time. */
type Point = { time: number; accountValue: string; pnl: string }

/** The word the venue puts before a perps-only period's name. */
const PERP_PREFIX = "perp"

/** The two series of a period joined by time; they must agree in length and times, and be in ascending time. */
function joined(venue: Venue, period: PeriodAnswer): Point[] {
  const { accountValueHistory: values, pnlHistory: pnls } = period
  const fits = values.every(
    ([time], index) => pnls[index]?.[0] === time && (index === 0 || time >= values[index - 1]![0]),
  )
  if (values.length !== pnls.length || !fits) throw venue.unexpected(ANSWER.portfolio)
  return values.map(([time, accountValue], index) => ({ time, accountValue, pnl: pnls[index]![1] }))
}

/** The point whose account value `better` prefers over the others', by exact comparison. */
function extremeValue(points: readonly Point[], better: (compared: number) => boolean): string {
  return points.reduce((best, point) =>
    better(compareDecimals(decimalOf(point.accountValue), decimalOf(best.accountValue))) ? point : best,
  ).accountValue
}

const NOT_READ = {
  read: false,
  volume: null,
  points: null,
  from: null,
  to: null,
  account_value: null,
  pnl: null,
} as const

/** The summary of the period `name`; `points` and `volume` are null for one the venue did not return. */
function summaryOf(name: string, perpOnly: boolean | null, points: readonly Point[] | null, volume: string | null) {
  const head = { period: cutText(name), perp_only: perpOnly }
  if (points === null || volume === null) return { ...head, ...NOT_READ }
  const first = points[0]
  const last = points[points.length - 1]
  return {
    ...head,
    read: true,
    volume,
    points: points.length,
    from: first ? isoExact(first.time) : null,
    to: last ? isoExact(last.time) : null,
    account_value: {
      first: first?.accountValue ?? null,
      last: last?.accountValue ?? null,
      min: points.length > 0 ? extremeValue(points, (compared) => compared < 0) : null,
      max: points.length > 0 ? extremeValue(points, (compared) => compared > 0) : null,
    },
    pnl: {
      first: first?.pnl ?? null,
      last: last?.pnl ?? null,
      change: first && last ? formatExact(subtract(decimalOf(last.pnl), decimalOf(first.pnl))) : null,
    },
  } satisfies PeriodSummary
}

/**
 * The account value and PnL the venue keeps for an address, from one `portfolio` request. Without `period`, every
 * period's summary (the eight the read names in order, then any the venue added, passed through under its own word);
 * a period the venue did not return is listed with `read: false`, never as zeros. With `period`, that one's summary and
 * its `history`: its newest {@link HISTORY_ROWS_CAP} points, the two series joined by time. Series that disagree in
 * length or times, or are out of order, are an unexpected answer. These are the venue's own figures at the times it
 * sampled; an address the venue has never seen answers with empty histories.
 */
export async function readPerformance(venue: Venue, params: PerformanceParams): Promise<PerformanceResult> {
  const network = venue.network.key
  const address = parseEvmAddress(params.address)
  const answer = await venue.info({ type: "portfolio", user: address.toLowerCase() }, portfolioAnswer, ANSWER.portfolio)
  const byName = indexed(venue, answer, ([name]) => name, ANSWER.portfolio)
  const known = new Set<string>(Object.values(PERIOD_NAMES))
  const names: { shown: string; venue: string; perpOnly: boolean | null }[] = [
    ...PERIODS.map((period) => ({
      shown: period,
      venue: PERIOD_NAMES[period],
      perpOnly: period.startsWith(PERP_PREFIX),
    })),
    ...answer.filter(([name]) => !known.has(name)).map(([name]) => ({ shown: name, venue: name, perpOnly: null })),
  ]
  const wanted = params.period === undefined ? names : names.filter((entry) => entry.shown === params.period)
  const series = wanted.map((entry) => {
    const period = byName.get(entry.venue)?.[1]
    return { entry, period, points: period ? joined(venue, period) : null }
  })
  const periods = series.map(({ entry, period, points }) =>
    summaryOf(entry.shown, entry.perpOnly, points, period?.vlm ?? null),
  )
  const only = params.period === undefined ? undefined : series[0]
  const shownPoints = only?.points ?? null
  return {
    network,
    address,
    periods,
    history:
      shownPoints === null
        ? null
        : {
            columns: [...HISTORY_COLUMNS],
            rows: shownPoints
              .slice(-HISTORY_ROWS_CAP)
              .map((point) => [isoExact(point.time), point.accountValue, point.pnl]),
            history_omitted: Math.max(0, shownPoints.length - HISTORY_ROWS_CAP),
          },
  }
}
