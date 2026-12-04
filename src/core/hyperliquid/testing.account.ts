import { baseFees, defaultVolumes, fakeFeesAnswer, type FakeDailyVolume, type FakeFees } from "./testing.fees"
import { FakeOrders, type FakeOrderInput } from "./testing.orders"
import { dexOfCoin, fakePerpStateAnswer, type FakePerpSummary, type FakePositionInput } from "./testing.perp"
import type { FakeToken } from "./testing.state"

/** A spot balance to add: its total, and what else a test needs; the rest has a default. */
export type FakeBalanceInput = {
  total: string
  hold?: string
  entryNtl?: string
  /** The token's index; by default the index of the token the fake lists under the coin's name, none when it lists none. `null` gives no index. */
  token?: number | null
}

type TokenList = () => readonly Pick<FakeToken, "name" | "index">[]

/**
 * What the venue knows about one address: its role, how it keeps its balances (`setMode`), its fees, its spot
 * balances, the positions and orders of each dex and its order history. Every builder returns the account, so a test
 * reads as `fake.mainnet.account(address).setMode("unifiedAccount").addPosition("BTC", { size: "0.5" })`. A position
 * or an order whose coin has a dex's prefix (`xyz:GOLD`) belongs to that dex, any other to the venue's own.
 */
export class FakeAccount {
  readonly #tokens: TokenList
  readonly #orders = new FakeOrders()
  readonly #balances: unknown[] = []
  readonly #positions = new Map<string | null, [string, FakePositionInput][]>()
  readonly #summaries = new Map<string | null, FakePerpSummary>()
  #role: { role: string; data?: Record<string, string> }
  #mode = "default"
  #fees = baseFees()
  #volumes: FakeDailyVolume[]

  /** `seen` is whether the venue knows the address: one it does not is `missing`, with no volume. */
  constructor(tokens: TokenList, seen: boolean) {
    this.#tokens = tokens
    this.#role = { role: seen ? "user" : "missing" }
    this.#volumes = defaultVolumes(seen)
  }

  /** Sets the venue's word for the role (`user`, `vault`, `agent`, `subAccount`, `missing`) and its `data`. */
  setRole(role: string, data?: Record<string, string>): this {
    this.#role = data === undefined ? { role } : { role, data }
    return this
  }

  /** Sets the venue's word for the account's mode (`default`, `unifiedAccount`, `portfolioMargin`, ...). */
  setMode(mode: string): this {
    this.#mode = mode
    return this
  }

  /** Sets the fees that differ from the base schedule. */
  setFees(fees: Partial<FakeFees>): this {
    this.#fees = { ...this.#fees, ...fees }
    return this
  }

  /** Sets the days of volume, oldest first, the last being today. */
  setVolumes(volumes: readonly FakeDailyVolume[]): this {
    this.#volumes = [...volumes]
    return this
  }

  /** Adds a spot balance. */
  addBalance(coin: string, input: FakeBalanceInput): this {
    const token = input.token === undefined ? this.#tokens().find((entry) => entry.name === coin)?.index : input.token
    this.#balances.push({
      coin,
      ...(token === undefined || token === null ? {} : { token }),
      total: input.total,
      hold: input.hold ?? "0.0",
      entryNtl: input.entryNtl ?? "0.0",
    })
    return this
  }

  /** Adds a position, on the dex the coin's prefix names; the size is signed, negative for a short. */
  addPosition(coin: string, input: FakePositionInput): this {
    const dex = dexOfCoin(coin)
    this.#positions.set(dex, [...(this.#positions.get(dex) ?? []), [coin, input]])
    return this
  }

  /** Sets the account value and the other figures of one dex's account (`null` for the venue's own dex). */
  setPerpState(dex: string | null, summary: FakePerpSummary): this {
    this.#summaries.set(dex, summary)
    return this
  }

  /** Adds an open order, on the dex the coin's prefix names; a spot coin belongs to the own dex, as the venue lists it. */
  addOpenOrder(order: FakeOrderInput): this {
    this.#orders.addOpen(order, dexOfCoin(order.coin))
    return this
  }

  /** Adds an order to the history with its status and the time of it, in milliseconds. */
  addHistoricalOrder(order: FakeOrderInput, status = "filled", statusTime = order.time ?? 0): this {
    this.#orders.addHistorical(order, status, statusTime)
    return this
  }

  /** Adds `count` historical orders, a second apart, the newest at the fake's clock; the venue answers the newest 2000. */
  generateHistory(count: number, status = "filled"): this {
    this.#orders.generateHistory(count, status)
    return this
  }

  /** The answer to `userRole`. */
  roleAnswer(): unknown {
    return this.#role
  }

  /** The answer to `userAbstraction`: the mode as a JSON string. */
  modeAnswer(): unknown {
    return this.#mode
  }

  /** The answer to `userFees`. */
  feesAnswer(now: number): unknown {
    return fakeFeesAnswer(this.#fees, this.#volumes, now)
  }

  /** The answer to `spotClearinghouseState`. */
  spotAnswer(): unknown {
    return { balances: this.#balances }
  }

  /** The answer to `clearinghouseState` for the dex `dex` names (`null` for the own dex); zeros when it holds nothing. */
  perpAnswer(dex: string | null, now: number): unknown {
    return fakePerpStateAnswer(this.#positions.get(dex) ?? [], this.#summaries.get(dex) ?? {}, now)
  }

  /** The answer to `frontendOpenOrders` for one dex. */
  openOrdersAnswer(dex: string | null): unknown[] {
    return this.#orders.openOrders(dex)
  }

  /** The answer to `historicalOrders`. */
  historyAnswer(): unknown[] {
    return this.#orders.historicalOrders()
  }

  /** The answer to `orderStatus`. */
  orderStatusAnswer(key: number | string): unknown {
    return this.#orders.orderStatus(key)
  }
}

/** The accounts of one network by their lower-case address: only an address a test set up is known to the venue. */
export class FakeAccounts {
  readonly #tokens: TokenList
  readonly #known = new Map<string, FakeAccount>()

  constructor(tokens: TokenList) {
    this.#tokens = tokens
  }

  /** The account at `address`, made on first use: from then on the venue knows it. */
  account(address: string): FakeAccount {
    const key = address.toLowerCase()
    const known = this.#known.get(key) ?? new FakeAccount(this.#tokens, true)
    this.#known.set(key, known)
    return known
  }

  /** What the venue answers for `address`: the account a test set up, else one it has never seen. */
  read(address: string): FakeAccount {
    return this.#known.get(address.toLowerCase()) ?? new FakeAccount(this.#tokens, false)
  }
}
