/** The fake's clock before a test sets it: a time that is neither on an hour nor on a second. */
export const FAKE_NOW = Date.UTC(2026, 5, 15, 12, 34, 56, 789)

/** When a market was listed in the fake unless a test says otherwise. */
export const FAKE_LISTED = Date.UTC(2025, 0, 1)

/** The most levels the fake gives a side of a book, the most candles it keeps and the most funding rows it answers with. */
export const FAKE_BOOK_SIDE_CAP = 20
export const FAKE_KEPT_CANDLES = 5000
export const FAKE_FUNDING_ROWS_CAP = 500

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The intervals the fake serves and the length of one candle of each; a month is read from the calendar. */
const FIXED_LENGTHS: Readonly<Record<string, number>> = {
  "1m": MINUTE,
  "3m": 3 * MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": HOUR,
  "2h": 2 * HOUR,
  "4h": 4 * HOUR,
  "8h": 8 * HOUR,
  "12h": 12 * HOUR,
  "1d": DAY,
  "3d": 3 * DAY,
  "1w": 7 * DAY,
}
const MONTH = "1M"

const MAX_FUNDING_OFFSET = 7
const RATE_SCALE = 8
const DEFAULT_LEVELS = 20

/** One price level of a book as the venue writes it. */
export type FakeBookLevel = { px: string; sz: string; n: number }

/** The two sides of a book, best first. */
export type FakeBook = { bids: FakeBookLevel[]; asks: FakeBookLevel[] }

/** One candle as the venue writes it. */
export type FakeCandle = {
  t: number
  T: number
  s: string
  i: string
  o: string
  c: string
  h: string
  l: string
  v: string
  n: number
}

/** One hour of funding as the venue writes it. */
export type FakeFundingRow = { coin: string; fundingRate: string; premium: string; time: number }

/** The prices a test sets for a market, which its listing and the exchange both give: the mid (`null` for none) and the mark. */
export type FakePrices = { midPx?: string | null; markPx?: string }

/** Whether the fake serves candles of `interval`. */
export function isFakeInterval(interval: string): boolean {
  return interval === MONTH || Object.hasOwn(FIXED_LENGTHS, interval)
}

function noise(seed: number, salt: number, modulo: number): number {
  return Math.abs(Math.imul(seed ^ Math.imul(salt, 0x9e3779b1), 2654435761)) % modulo
}

function coinSeed(coin: string): number {
  return Array.from(coin).reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) | 0, 7)
}

function tenths(units: number): string {
  return (units / 10).toFixed(1)
}

function scaled(units: number): string {
  const digits = String(Math.abs(units)).padStart(RATE_SCALE + 1, "0")
  return `${units < 0 ? "-" : ""}${digits.slice(0, -RATE_SCALE)}.${digits.slice(-RATE_SCALE)}`
}

function monthStart(time: number, monthsBack: number): number {
  const date = new Date(time)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - monthsBack, 1)
}

function defaultLevels(side: "bids" | "asks"): FakeBookLevel[] {
  return Array.from({ length: DEFAULT_LEVELS }, (_, i) => ({
    px: tenths(side === "bids" ? 1002 - i : 1003 + i),
    sz: tenths(15 + i),
    n: i + 1,
  }))
}

/**
 * What one network of the fake holds about a market's book, candles and funding: books a test sets (a default book
 * otherwise) and the time each market was listed. Candles and funding rows are generated from the listing time up to
 * the clock the caller gives, deterministically, and served as the venue does: candles only the newest 5000 of an
 * interval (counting the ones that exist, so gaps keep older ones), the one still forming last, the one open at the
 * request's start included, and funding hourly rows, at most 500 a response, filled from the start.
 */
export class FakeMarketData {
  readonly #books = new Map<string, FakeBook>()
  readonly #listed = new Map<string, number>()
  readonly #gaps = new Map<string, [number, number][]>()
  readonly #prices = new Map<string, FakePrices>()

  /** Sets the mid and the mark of `coin` that differ from the listing's defaults, over what was set before. */
  setPrices(coin: string, prices: FakePrices): this {
    this.#prices.set(coin, { ...this.#prices.get(coin), ...prices })
    return this
  }

  /** The prices a test set for `coin`; none when it set none. */
  pricesOf(coin: string): FakePrices {
    return this.#prices.get(coin) ?? {}
  }

  /** Sets the book of `coin`; a side left out is empty. The fake serves at most 20 levels of a side. */
  setBook(coin: string, book: Partial<FakeBook>): this {
    this.#books.set(coin, { bids: book.bids ?? [], asks: book.asks ?? [] })
    return this
  }

  /** Sets when `coin` was listed, in milliseconds: nothing exists for it before. */
  setListed(coin: string, time: number): this {
    this.#listed.set(coin, time)
    return this
  }

  #listedAt(coin: string): number {
    return this.#listed.get(coin) ?? FAKE_LISTED
  }

  /** The answer to `l2Book`: the set book or the default one, an empty book for a market that is `delisted`. */
  l2Book(coin: string, now: number, delisted: boolean): unknown {
    const book: FakeBook = delisted
      ? { bids: [], asks: [] }
      : (this.#books.get(coin) ?? { bids: defaultLevels("bids"), asks: defaultLevels("asks") })
    return { coin, time: now, levels: [book.bids.slice(0, FAKE_BOOK_SIDE_CAP), book.asks.slice(0, FAKE_BOOK_SIDE_CAP)] }
  }

  #openBefore(interval: string, time: number): number {
    return interval === MONTH ? monthStart(time, 1) : time - FIXED_LENGTHS[interval]!
  }

  /** Sets a stretch of `[from, to]` in which `coin` has no candle, as a thin market has none where nothing traded. */
  setGap(coin: string, from: number, to: number): this {
    this.#gaps.set(coin, [...(this.#gaps.get(coin) ?? []), [from, to]])
    return this
  }

  /** Every candle open of the interval from the listing to `now` that is not in a gap, the newest 5000 of them, newest first. */
  #opens(coin: string, interval: string, now: number): number[] {
    const listed = this.#listedAt(coin)
    const gaps = this.#gaps.get(coin) ?? []
    const length = FIXED_LENGTHS[interval]
    const newest = length === undefined ? monthStart(now, 0) : Math.floor(now / length) * length
    const opens: number[] = []
    for (
      let open = newest;
      open >= listed && opens.length < FAKE_KEPT_CANDLES;
      open = this.#openBefore(interval, open)
    ) {
      if (!gaps.some(([from, to]) => open >= from && open <= to)) opens.push(open)
    }
    return opens
  }

  #closesAt(interval: string, open: number): number {
    return (interval === MONTH ? monthStart(open, -1) : open + FIXED_LENGTHS[interval]!) - 1
  }

  /**
   * The answer to `candleSnapshot` for an interval the fake serves: the candles that opened in `[start, end]`, oldest
   * first, and before them, as the venue does, the candle that was open at `start` when it opened earlier.
   */
  candles(coin: string, interval: string, start: number, end: number, now: number): FakeCandle[] {
    const seed = coinSeed(coin)
    return this.#opens(coin, interval, now)
      .filter((open) => (open >= start || this.#closesAt(interval, open) >= start) && open <= end)
      .reverse()
      .map((t) => {
        const open = 1000 + noise(t + seed, 1, 200)
        const close = 1000 + noise(t + seed, 2, 200)
        return {
          t,
          T: this.#closesAt(interval, t),
          s: coin,
          i: interval,
          o: tenths(open),
          c: tenths(close),
          h: tenths(Math.max(open, close) + noise(t + seed, 3, 20)),
          l: tenths(Math.min(open, close) - noise(t + seed, 4, 20)),
          v: `${1 + noise(t + seed, 5, 500)}.${noise(t + seed, 6, 10)}`,
          n: 1 + noise(t + seed, 7, 300),
        }
      })
  }

  /** The answer to `fundingHistory`: the hourly rows in `[start, end]` from the listing to `now`, the first 500, oldest first. */
  funding(coin: string, start: number, end: number, now: number): FakeFundingRow[] {
    const from = Math.max(start, this.#listedAt(coin))
    const until = Math.min(end, now)
    const rows: FakeFundingRow[] = []
    for (let hour = Math.floor(from / HOUR); rows.length < FAKE_FUNDING_ROWS_CAP; hour++) {
      const time = hour * HOUR + 1 + (hour % MAX_FUNDING_OFFSET)
      if (time > until) break
      if (time < from) continue
      rows.push({ coin, fundingRate: scaled(((hour % 9) - 3) * 125), premium: scaled(((hour % 5) - 2) * 40), time })
    }
    return rows
  }
}
