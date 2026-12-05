/** The most fills the fake answers `userFills` and `userFillsByTime` with in one response. */
export const FAKE_FILLS_CAP = 2000

/** How many of an account's newest fills the fake serves at all: a window older than them answers `[]`. */
export const FAKE_FILLS_KEPT = 10_000

const SECOND = 1000

/** A fill to add: what the venue lists, with defaults for the rest. */
export type FakeFillInput = {
  coin: string
  /** `B` buys, `A` sells. */
  side: "B" | "A"
  price: string
  size: string
  /** Milliseconds. Fills at one time keep the order they were added in. */
  time: number
  /** `Buy` or `Sell` by the side by default. */
  dir?: string
  startPosition?: string
  closedPnl?: string
  /** A fee in `feeToken`; a negative one is a rebate. `0.01` by default. */
  fee?: string
  /** `USDC` by default. */
  feeToken?: string
  /** True (a taker) by default. */
  crossed?: boolean
  /** The order id; a new one by default. */
  oid?: number
  /** The trade id; a new one by default. */
  tid?: number
  hash?: string
  cloid?: string | null
  /** A builder's fee, which the venue includes in `fee` and lists only when it is not 0. */
  builderFee?: string
  liquidation?: { liquidatedUser?: string; markPx: string; method: string }
  twapId?: number | null
}

/** A run of fills: `count` of them from `from`, `perStep` at each time, `stepMs` apart. */
export type FakeFillRun = Partial<Omit<FakeFillInput, "time" | "oid" | "tid" | "hash">> & {
  count: number
  from: number
  /** Milliseconds between one time and the next; a second by default. */
  stepMs?: number
  /** How many fills share each time (one order filled against several); one by default. */
  perStep?: number
}

/** One fill as the venue writes it. */
type FillJson = {
  coin: string
  px: string
  sz: string
  side: string
  time: number
  startPosition: string
  dir: string
  closedPnl: string
  hash: string
  oid: number
  crossed: boolean
  fee: string
  feeToken: string
  tid: number
  builderFee?: string
} & Record<string, unknown>

function scaleOf(text: string): number {
  return (text.split(".")[1] ?? "").length
}

/** `a` plus `b`, both decimal texts, exact, written with as many decimals as the longer one. */
function addText(a: string, b: string): string {
  const scale = Math.max(scaleOf(a), scaleOf(b))
  const units = (text: string) => BigInt(text.replace(".", "")) * 10n ** BigInt(scale - scaleOf(text))
  const total = units(a) + units(b)
  const digits = (total < 0n ? -total : total).toString().padStart(scale + 1, "0")
  const whole = digits.slice(0, digits.length - scale)
  const fraction = digits.slice(digits.length - scale)
  return `${total < 0n ? "-" : ""}${whole}${scale > 0 ? `.${fraction}` : ""}`
}

function hashOf(tid: number): string {
  return `0x${tid.toString(16).padStart(64, "0")}`
}

/**
 * The fills of one account. `newest` is `userFills`: the newest first, at most {@link FAKE_FILLS_CAP}. `window` is
 * `userFillsByTime`: only the newest {@link FAKE_FILLS_KEPT} fills are served at all, those inside the window come
 * oldest first from the start, and the response holds at most {@link FAKE_FILLS_CAP}. Fills at one millisecond keep one
 * order across requests. With `aggregate` the fills of one order at one time (same coin, side and direction) are
 * merged: sizes, fees and closed PnL summed, and the first fill's price kept, so a test merges fills of one price.
 */
export class FakeFills {
  readonly #fills: FillJson[] = []
  #next = 1

  /** Adds one fill. */
  add(input: FakeFillInput): void {
    const tid = input.tid ?? this.#next++
    const fill: FillJson = {
      coin: input.coin,
      px: input.price,
      sz: input.size,
      side: input.side,
      time: input.time,
      startPosition: input.startPosition ?? "0.0",
      dir: input.dir ?? (input.side === "B" ? "Buy" : "Sell"),
      closedPnl: input.closedPnl ?? "0.0",
      hash: input.hash ?? hashOf(tid),
      oid: input.oid ?? tid,
      crossed: input.crossed ?? true,
      fee: input.fee ?? "0.01",
      feeToken: input.feeToken ?? "USDC",
      tid,
    }
    if (input.cloid !== undefined) fill.cloid = input.cloid
    if (input.builderFee !== undefined) fill.builderFee = input.builderFee
    if (input.liquidation !== undefined) fill.liquidation = input.liquidation
    if (input.twapId !== undefined) fill.twapId = input.twapId
    this.#fills.push(fill)
  }

  /** Adds a run of fills; the fills of one step are one order, so they share an order id. */
  addRun(run: FakeFillRun): void {
    const { count, from, stepMs = SECOND, perStep = 1, ...input } = run
    const firstOid = this.#next
    for (let place = 0; place < count; place++) {
      const step = Math.floor(place / perStep)
      this.add({
        coin: "BTC",
        side: "B",
        price: "100.0",
        size: "1.0",
        ...input,
        time: from + step * stepMs,
        oid: firstOid + step,
      })
    }
  }

  #chronological(): FillJson[] {
    return [...this.#fills].sort((a, b) => a.time - b.time)
  }

  #aggregated(fills: readonly FillJson[]): FillJson[] {
    const merged = new Map<string, FillJson>()
    for (const fill of fills) {
      const key = [fill.time, fill.oid, fill.coin, fill.side, fill.dir].join("|")
      const first = merged.get(key)
      if (!first) {
        merged.set(key, { ...fill })
        continue
      }
      first.sz = addText(first.sz, fill.sz)
      first.fee = addText(first.fee, fill.fee)
      first.closedPnl = addText(first.closedPnl, fill.closedPnl)
      if (fill.builderFee !== undefined) first.builderFee = addText(first.builderFee ?? "0", fill.builderFee)
    }
    return [...merged.values()]
  }

  #served(aggregate: boolean): FillJson[] {
    const kept = this.#chronological().slice(-FAKE_FILLS_KEPT)
    return aggregate ? this.#aggregated(kept) : kept
  }

  /** The answer to `userFills`: the newest fills, newest first. */
  newest(aggregate: boolean): unknown[] {
    return this.#served(aggregate).reverse().slice(0, FAKE_FILLS_CAP)
  }

  /** The answer to `userFillsByTime`: the fills from `start` to `end`, both inclusive, oldest first. */
  window(start: number, end: number, aggregate: boolean): unknown[] {
    return this.#served(aggregate)
      .filter((fill) => fill.time >= start && fill.time <= end)
      .slice(0, FAKE_FILLS_CAP)
  }
}
