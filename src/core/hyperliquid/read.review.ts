import { ToolError } from "../errors"
import { parseEvmAddress } from "../evm/address"
import { ANSWER } from "./listing.shared"
import { KEPT_NOTE, requestOf } from "./read.fills"
import { historyWindow, isoExact, pageOf } from "./read.history"
import { fundingRequestOf } from "./read.payments"
import {
  REVIEW_FILLS_MAX,
  REVIEW_FILLS_REQUESTS,
  REVIEW_LOOKBACK_DAYS,
  REVIEW_PAYMENTS_MAX,
  REVIEW_PAYMENTS_PER_REQUEST,
  REVIEW_PAYMENTS_REQUESTS,
  type ReviewResult,
} from "./read.review.schema"
import { readSeries, type Halt, type Series } from "./read.review.series"
import { viewOf } from "./read.review.view"
import { DAY_MS, type Timed } from "./read.window"
import { resolveMarket } from "./resolve"
import { FILLS_RESPONSE_CAP, fillsAnswer } from "./venue.fills"
import { paymentsAnswer } from "./venue.history"
import type { Venue } from "./venue"

/** The arguments `review` takes besides the network, as the tool checked their shapes. */
export type ReviewParams = {
  address: string
  coin?: string
  dex?: string
  start?: string
  end?: string
}

/** What a series that was cut by the review's budget says it did not read, and how to read the rest. */
function cutNote(what: "fills" | "payments", reachedTo: number, most: number): string {
  const time = isoExact(reachedTo)
  return `Any ${what} after ${time} up to the window's end were not read: a review reads at most ${most} of an account's ${what}, so the markets' ${what === "fills" ? "fill" : "funding"} figures cover only up to there. A shorter window, or \`${what}\` from that time paged with its \`next_cursor\`, reads the rest.`
}

/** What a series read, as `coverage` gives it. */
function coverageOf(series: Series<Timed>): ReviewResult["coverage"]["fills"] {
  const page = pageOf(series.rows)
  return { read: series.rows.length, from: page?.from ?? null, to: page?.to ?? null, complete: series.complete }
}

/**
 * What an account did over a window, as sums of facts: no finding, no score and no advice, and nothing converted
 * between tokens. The window is `start` (7 days before `end` by default) to `end` (now by default). It reads the
 * window's fills (`userFillsByTime`) in at most {@link REVIEW_FILLS_REQUESTS} requests (up to
 * {@link REVIEW_FILLS_MAX} fills) and its funding payments (`userFunding`) in at most {@link REVIEW_PAYMENTS_REQUESTS}
 * (up to {@link REVIEW_PAYMENTS_MAX}), each series forward through {@link readSeries}, the two together. A full request
 * of fills weighs about a tenth of a minute's request budget, so a busy account's review can spend about a third of
 * it. A series is complete only where the read saw the window's end; one that is not says so in `coverage` and in
 * `not_read`, and the figures cover only up to what was read. `coin` (a perp or a spot pair, resolved before the venue
 * is asked; `dex` only as part of naming it) keeps one market's rows; a spot pair has no funding, so its review makes
 * no `userFunding` request and gives no payments coverage and no funding total. A failure of one series stops the other's
 * further requests. An address the venue has never seen, and an agent wallet's, review as empty.
 */
export async function readReview(venue: Venue, params: ReviewParams): Promise<ReviewResult> {
  const network = venue.network.key
  const address = parseEvmAddress(params.address)
  const user = address.toLowerCase()
  if (params.dex !== undefined && params.coin === undefined) {
    throw new ToolError("invalid_argument", "`dex` only names a `coin`; leave it out to review every market.")
  }
  const window = historyWindow(params, null, REVIEW_LOOKBACK_DAYS * DAY_MS, venue.now())
  const market = params.coin === undefined ? null : await resolveMarket(venue, params.coin, params.dex)
  const coin = market?.coin ?? null
  const halt: Halt = { stopped: false }
  const guarded = <T>(read: Promise<T>): Promise<T> =>
    read.catch((error: unknown) => {
      halt.stopped = true
      throw error
    })
  const readsFunding = market?.kind !== "spot"
  const [fills, payments] = await Promise.all([
    guarded(
      readSeries({
        venue,
        what: ANSWER.fills,
        window,
        requests: REVIEW_FILLS_REQUESTS,
        perRequest: FILLS_RESPONSE_CAP,
        belongs: { method: "fills", network, address: user, coin, aggregate: false },
        fetch: (bounds) => venue.info(requestOf(user, false, bounds), fillsAnswer, ANSWER.fills),
        keep: coin === null ? undefined : (fill) => fill.coin === coin,
        halt,
      }),
    ),
    readsFunding
      ? guarded(
          readSeries({
            venue,
            what: ANSWER.payments,
            window,
            requests: REVIEW_PAYMENTS_REQUESTS,
            perRequest: REVIEW_PAYMENTS_PER_REQUEST,
            belongs: { method: "payments", network, address: user, coin, aggregate: false },
            fetch: (bounds) => venue.info(fundingRequestOf(user, bounds), paymentsAnswer, ANSWER.payments),
            keep: coin === null ? undefined : ({ delta }) => delta.coin === coin,
            halt,
          }),
        )
      : null,
  ])
  const notRead = [
    ...(fills.reachedTo === null ? [] : [cutNote("fills", fills.reachedTo, REVIEW_FILLS_MAX)]),
    ...(payments === null || payments.reachedTo === null
      ? []
      : [cutNote("payments", payments.reachedTo, REVIEW_PAYMENTS_MAX)]),
    KEPT_NOTE,
  ]
  return {
    network,
    address,
    window: { start: isoExact(window.start), end: isoExact(window.end) },
    ...(coin === null ? {} : { coin }),
    coverage: { fills: coverageOf(fills), payments: payments === null ? null : coverageOf(payments) },
    ...viewOf(venue, user, fills.rows, payments?.rows ?? null),
    not_read: notRead,
  }
}
