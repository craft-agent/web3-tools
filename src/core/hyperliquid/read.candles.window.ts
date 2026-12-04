import { isoTimeMs } from "../time"
import { DAY_MS, HOUR_MS, MINUTE_MS } from "./read.window"

/** Every interval of a candle the venue knows. */
export const INTERVALS = [
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "8h",
  "12h",
  "1d",
  "3d",
  "1w",
  "1M",
] as const

/** One interval a candle has. */
export type Interval = (typeof INTERVALS)[number]

/** The most candles of one coin and interval the venue keeps: the newest ones. */
export const KEPT_CANDLES = 5000

/**
 * How long a candle of each interval is in milliseconds. A month has no one length: `1M` is its longest, 31 days, so a
 * window of `limit` of them never holds fewer than `limit` candles, and the page is then cut to the newest `limit`.
 */
export const INTERVAL_MS: Readonly<Record<Interval, number>> = {
  "1m": MINUTE_MS,
  "3m": 3 * MINUTE_MS,
  "5m": 5 * MINUTE_MS,
  "15m": 15 * MINUTE_MS,
  "30m": 30 * MINUTE_MS,
  "1h": HOUR_MS,
  "2h": 2 * HOUR_MS,
  "4h": 4 * HOUR_MS,
  "8h": 8 * HOUR_MS,
  "12h": 12 * HOUR_MS,
  "1d": DAY_MS,
  "3d": 3 * DAY_MS,
  "1w": 7 * DAY_MS,
  "1M": 31 * DAY_MS,
}

/** The earliest time the venue still keeps candles of `interval` from, `now` being the time of the read. */
export function oldestKept(interval: Interval, now: number): number {
  return now - KEPT_CANDLES * INTERVAL_MS[interval]
}

/**
 * What a window that starts before `oldest` may not get: the venue keeps only the newest {@link KEPT_CANDLES} candles
 * of an interval, so candles before about `oldest` (an estimate from the interval's length: a market with gaps may keep
 * slightly older ones, which a read returns when the venue has them) cannot be read at `interval`.
 */
export function unreadNote(interval: Interval, start: number, oldest: number): string {
  return `The window starts at ${isoTimeMs(start)}, but the venue keeps only the newest ${KEPT_CANDLES} candles of an interval, so candles before about ${isoTimeMs(oldest)} cannot be read at interval ${interval}. A longer interval reaches further back.`
}
