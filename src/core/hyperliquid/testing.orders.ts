import { FAKE_NOW } from "./testing.market"

/** The most rows the fake answers `historicalOrders` with: the newest. */
export const FAKE_HISTORY_CAP = 2000

const FIRST_OID = 1000
const MINUTE = 60_000
const SECOND = 1000
const GENERATED_COINS = ["BTC", "ETH", "SOL"]
const NO_TRIGGER = { price: "0.0", condition: "N/A" }

/** An order to add: what the venue lists, with defaults for the rest; a trigger makes it a trigger order. */
export type FakeOrderInput = {
  coin: string
  /** `B` buys, `A` sells. */
  side: "B" | "A"
  price: string
  size: string
  /** The size the order was placed with; the size by default. */
  origSize?: string
  /** The order id; the next one the account has by default. */
  oid?: number
  /** Milliseconds; the fake's clock by default. */
  time?: number
  /** `Limit` by default. */
  type?: string
  /** `Gtc` by default; `null` for none. */
  tif?: string | null
  reduceOnly?: boolean
  trigger?: { price: string; condition?: string; positionTpsl?: boolean }
  /** Orders attached to this one, which get ids of their own. */
  children?: readonly FakeOrderInput[]
  /** A client order id, `0x` and 32 hex digits. */
  cloid?: string | null
}

/** One order as the venue writes it, with the keys a lookup needs. */
type OrderJson = { coin: string; oid: number; cloid: string | null; timestamp: number } & Record<string, unknown>

/** What a cancel matches an open order by. */
export type FakeOpenOrder = Pick<OrderJson, "coin" | "oid" | "cloid">

/** One row of the order history as the venue writes it. */
type HistoryRow = { order: OrderJson; status: string; statusTimestamp: number }

/** The orders of one account: open ones by dex (spot with the own dex), and the history with the statuses. */
export class FakeOrders {
  readonly #open = new Map<string | null, OrderJson[]>()
  readonly #history: HistoryRow[] = []
  #oid = FIRST_OID

  #json(input: FakeOrderInput): OrderJson {
    const oid = input.oid ?? this.#oid++
    const children = (input.children ?? []).map((child) => this.#json(child))
    return {
      coin: input.coin,
      side: input.side,
      limitPx: input.price,
      sz: input.size,
      origSz: input.origSize ?? input.size,
      oid,
      timestamp: input.time ?? FAKE_NOW,
      orderType: input.type ?? "Limit",
      tif: input.tif === undefined ? "Gtc" : input.tif,
      reduceOnly: input.reduceOnly === true,
      isTrigger: input.trigger !== undefined,
      triggerPx: input.trigger?.price ?? NO_TRIGGER.price,
      triggerCondition: input.trigger ? (input.trigger.condition ?? "Price below 90000") : NO_TRIGGER.condition,
      isPositionTpsl: input.trigger?.positionTpsl === true,
      children,
      cloid: input.cloid ?? null,
    }
  }

  /** An open order of the dex `dex` names (`null` for the own dex, which also holds the spot orders); its id. */
  addOpen(input: FakeOrderInput, dex: string | null): number {
    const order = this.#json(input)
    this.#open.set(dex, [...(this.#open.get(dex) ?? []), order])
    return order.oid
  }

  /**
   * Takes the first open order `match` accepts, from whichever dex holds it, and puts it in the history as `canceled`
   * at `now`; whether there was one.
   */
  cancelOpen(match: (order: FakeOpenOrder) => boolean, now: number): boolean {
    for (const [dex, orders] of this.#open) {
      const index = orders.findIndex(match)
      const order = orders[index]
      if (!order) continue
      this.#open.set(
        dex,
        orders.filter((_, place) => place !== index),
      )
      this.#history.push({ order, status: "canceled", statusTimestamp: now })
      return true
    }
    return false
  }

  /** An order with a status and the time of that status, which orders the history; its id. */
  addHistorical(input: FakeOrderInput, status: string, statusTime: number): number {
    const order = this.#json(input)
    this.#history.push({ order, status, statusTimestamp: statusTime })
    return order.oid
  }

  /** `count` orders with `status`, a second apart, the newest at the fake's clock. */
  generateHistory(count: number, status: string): void {
    for (let place = 0; place < count; place++) {
      const side = place % 2 === 0 ? "B" : "A"
      const coin = GENERATED_COINS[place % GENERATED_COINS.length] as string
      const time = FAKE_NOW - place * SECOND
      this.addHistorical({ coin, side, price: "100.0", size: "1.0", time: time - MINUTE }, status, time)
    }
  }

  /** The answer to `frontendOpenOrders` for one dex. */
  openOrders(dex: string | null): unknown[] {
    return this.#open.get(dex) ?? []
  }

  /** The answer to `historicalOrders`: the newest 2000 rows, newest status first. */
  historicalOrders(): unknown[] {
    return [...this.#history].sort((a, b) => b.statusTimestamp - a.statusTimestamp).slice(0, FAKE_HISTORY_CAP)
  }

  /** The answer to `orderStatus` for an order id or a client order id: the order, or `unknownOid`. */
  orderStatus(key: number | string): unknown {
    const same = (order: OrderJson) =>
      typeof key === "number" ? order.oid === key : order.cloid?.toLowerCase() === key.toLowerCase()
    const open = [...this.#open.values()].flat().find(same)
    const row = open
      ? { order: open, status: "open", statusTimestamp: open.timestamp }
      : this.#history.find((entry) => same(entry.order))
    return row ? { status: "order", order: row } : { status: "unknownOid" }
  }
}
