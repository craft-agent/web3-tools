import { add, formatExact, type Decimal } from "./decimal"
import { FakeSpotBalances, type FakeBalanceInput, type TokenList } from "./testing.balances"
import { baseFees, defaultVolumes, fakeFeesAnswer, type FakeDailyVolume, type FakeFees } from "./testing.fees"
import { FakeFills, type FakeFillInput, type FakeFillRun } from "./testing.fills"
import {
  FakeLedger,
  FakePayments,
  FakePortfolio,
  type FakeLedgerInput,
  type FakePaymentInput,
  type FakePaymentRun,
  type FakePeriodSeries,
} from "./testing.history"
import { FakeOrders, type FakeOpenOrder, type FakeOrderInput } from "./testing.orders"
import { dexOfCoin, fakePerpStateAnswer, type FakePerpSummary, type FakePositionInput } from "./testing.perp"
import { decimalOf } from "./venue.decimal"

export type { FakeBalanceInput } from "./testing.balances"

/** The leverage an account has set on a market, as `activeAssetData` gives it. */
export type FakeLeverage = { type: "cross" | "isolated"; value: number }

/** What a market's leverage is when a test set none and the account holds no position there: cross at the fake's usual maximum. */
const DEFAULT_LEVERAGE: FakeLeverage = { type: "cross", value: 20 }

/**
 * What the venue knows about one address: its role, how it keeps its balances (`setMode`), its fees, its spot
 * balances, the positions and orders of each dex, its order history, its fills, funding payments and ledger updates and
 * its portfolio. Every builder returns the account, so a test
 * reads as `fake.mainnet.account(address).setMode("unifiedAccount").addPosition("BTC", { size: "0.5" })`. A position
 * or an order whose coin has a dex's prefix (`xyz:GOLD`) belongs to that dex, any other to the venue's own.
 */
export class FakeAccount {
  readonly #orders = new FakeOrders()
  readonly #fills = new FakeFills()
  readonly #payments = new FakePayments()
  readonly #ledger = new FakeLedger()
  readonly #portfolio = new FakePortfolio()
  readonly #spot: FakeSpotBalances
  readonly #positions = new Map<string | null, [string, FakePositionInput][]>()
  readonly #summaries = new Map<string | null, FakePerpSummary>()
  readonly #leverage = new Map<string, FakeLeverage>()
  #role: { role: string; data?: Record<string, string> }
  #mode = "default"
  #fees = baseFees()
  #volumes: FakeDailyVolume[]

  /** `seen` is whether the venue knows the address: one it does not is `missing`, with no volume. */
  constructor(tokens: TokenList, seen: boolean) {
    this.#spot = new FakeSpotBalances(tokens)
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
    this.#spot.add(coin, input)
    return this
  }

  /** What the venue says is available of the token with this index after maintenance, which an account of a mode that keeps one balance has (`tokenToAvailableAfterMaintenance`). */
  setAvailableAfterMaintenance(token: number, figure: string): this {
    this.#spot.setCap(token, figure)
    return this
  }

  /** The venue's word for the account's mode. */
  mode(): string {
    return this.#mode
  }

  /** What is free of the spot token with this index: its total less its hold. */
  spotFree(token: number): Decimal {
    return this.#spot.free(token)
  }

  /** Moves `delta`, which is signed, of the spot token with this index. */
  moveSpot(token: number, delta: Decimal): this {
    this.#spot.move(token, delta)
    return this
  }

  /** What the venue's own dex lets the account withdraw: the perp balance a move draws on. */
  perpFree(): Decimal {
    return decimalOf(this.#summaries.get(null)?.withdrawable ?? "0.0")
  }

  /** Moves `delta`, which is signed, of the venue's own dex's USDC: what is withdrawable, the account value and the raw balance each change by it. */
  movePerp(delta: Decimal): this {
    const summary = this.#summaries.get(null) ?? {}
    const shifted = (figure: string | undefined) => formatExact(add(decimalOf(figure ?? "0.0"), delta))
    this.#summaries.set(null, {
      ...summary,
      withdrawable: shifted(summary.withdrawable),
      accountValue: shifted(summary.accountValue),
      rawUsd: shifted(summary.rawUsd),
    })
    return this
  }

  /** Adds a position, on the dex the coin's prefix names; the size is signed, negative for a short. */
  addPosition(coin: string, input: FakePositionInput): this {
    const dex = dexOfCoin(coin)
    this.#positions.set(dex, [...(this.#positions.get(dex) ?? []), [coin, input]])
    return this
  }

  /** Sets the leverage the account has on `coin`, which `activeAssetData` gives whether or not it holds a position there. */
  setLeverage(coin: string, leverage: FakeLeverage): this {
    this.#leverage.set(coin, leverage)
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

  /** Places an order the way the venue takes one: it rests among the open orders, or ends in the history as `filled` at `now`; its id. */
  placeOrder(order: FakeOrderInput, status: "open" | "filled", now: number): number {
    if (status === "open") return this.#orders.addOpen(order, dexOfCoin(order.coin))
    return this.#orders.addHistorical(order, status, now)
  }

  #position(coin: string): [string, FakePositionInput] | undefined {
    return (this.#positions.get(dexOfCoin(coin)) ?? []).find(([name]) => name === coin)
  }

  /** The signed size of the position in the perp `coin`, negative for a short; `0` when the account holds none. */
  positionSize(coin: string): string {
    return this.#position(coin)?.[1].size ?? "0"
  }

  /**
   * Sets the leverage on `coin` as an update of it does: `activeAssetData` and the account's position there, if it
   * holds one, then report it. The position keeps the margin it holds.
   */
  applyLeverage(coin: string, leverage: FakeLeverage): this {
    this.#leverage.set(coin, leverage)
    const held = this.#position(coin)
    if (held) held[1] = { ...held[1], leverage: { ...held[1].leverage, ...leverage } }
    return this
  }

  /** The margin the account's isolated position in `coin` holds, as the venue writes it; `undefined` when it holds none, or its position is cross. */
  isolatedMargin(coin: string): string | undefined {
    const leverage = this.#position(coin)?.[1].leverage
    return leverage?.type === "isolated" ? (leverage.rawUsd ?? "0.0") : undefined
  }

  /** Changes the margin of the account's isolated position in `coin` by `delta`, which is signed; a position that is not isolated is left as it is. */
  moveIsolatedMargin(coin: string, delta: string): this {
    const held = this.#position(coin)
    const margin = this.isolatedMargin(coin)
    if (held?.[1].leverage && margin !== undefined) {
      const rawUsd = formatExact(add(decimalOf(margin), decimalOf(delta)))
      held[1] = { ...held[1], leverage: { ...held[1].leverage, rawUsd } }
    }
    return this
  }

  /** Changes the position in the perp `coin` by `delta`, which is signed: a fill that opens one adds it, and one that closes it takes it away. */
  applyFill(coin: string, delta: string): this {
    const dex = dexOfCoin(coin)
    const found = (this.#positions.get(dex) ?? []).find(([name]) => name === coin)
    if (!found) return this.addPosition(coin, { size: delta })
    const size = formatExact(add(decimalOf(found[1].size), decimalOf(delta)))
    if (decimalOf(size).units === 0n) {
      this.#positions.set(
        dex,
        (this.#positions.get(dex) ?? []).filter((entry) => entry !== found),
      )
    } else {
      found[1] = { ...found[1], size }
    }
    return this
  }

  /** Cancels the first open order `match` accepts: it leaves the open orders and enters the history as `canceled` at `now`; whether there was one. */
  cancelOpenOrder(match: (order: FakeOpenOrder) => boolean, now: number): boolean {
    return this.#orders.cancelOpen(match, now)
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

  /** Adds a fill; see {@link FakeFillInput}. */
  addFill(input: FakeFillInput): this {
    this.#fills.add(input)
    return this
  }

  /** Adds a run of fills, several of which may share a millisecond; see {@link FakeFillRun}. */
  addFillRun(run: FakeFillRun): this {
    this.#fills.addRun(run)
    return this
  }

  /** Adds a funding payment; see {@link FakePaymentInput}. */
  addFundingPayment(input: FakePaymentInput): this {
    this.#payments.add(input)
    return this
  }

  /** Adds a run of funding payments an hour apart; see {@link FakePaymentRun}. */
  addFundingPayments(run: FakePaymentRun): this {
    this.#payments.addRun(run)
    return this
  }

  /** Adds a non-funding ledger update; see {@link FakeLedgerInput}. */
  addLedgerUpdate(input: FakeLedgerInput): this {
    this.#ledger.add(input)
    return this
  }

  /** Sets the most ledger updates a response holds (2000 by default). */
  setLedgerCap(cap: number): this {
    this.#ledger.setCap(cap)
    return this
  }

  /** Sets the series of one portfolio period by the venue's name for it (`day`, `allTime`, `perpWeek`, ...). */
  setPortfolioPeriod(period: string, series: FakePeriodSeries): this {
    this.#portfolio.set(period, series)
    return this
  }

  /** Takes a period out of the portfolio the venue answers with. */
  dropPortfolioPeriod(period: string): this {
    this.#portfolio.drop(period)
    return this
  }

  /** The answer to `userFills`: the newest fills, newest first. */
  fillsAnswer(aggregate: boolean): unknown[] {
    return this.#fills.newest(aggregate)
  }

  /** The answer to `userFillsByTime`. */
  fillsByTimeAnswer(start: number, end: number, aggregate: boolean): unknown[] {
    return this.#fills.window(start, end, aggregate)
  }

  /** The answer to `userFunding`. */
  paymentsAnswer(start: number, end: number): unknown[] {
    return this.#payments.answer(start, end)
  }

  /** The answer to `userNonFundingLedgerUpdates`. */
  ledgerAnswer(start: number, end: number): unknown[] {
    return this.#ledger.answer(start, end)
  }

  /** The answer to `portfolio`. */
  portfolioAnswer(): unknown[] {
    return this.#portfolio.answer()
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
    return this.#spot.answer()
  }

  /** The answer to `clearinghouseState` for the dex `dex` names (`null` for the own dex); zeros when it holds nothing. */
  perpAnswer(dex: string | null, now: number): unknown {
    return fakePerpStateAnswer(this.#positions.get(dex) ?? [], this.#summaries.get(dex) ?? {}, now)
  }

  /**
   * The answer to `activeAssetData` for `coin`: the leverage a test set, else the one of the account's position
   * there, else the default; with fields the read does not use.
   */
  activeAssetAnswer(coin: string): unknown {
    const held = this.#position(coin)?.[1].leverage
    const leverage = this.#leverage.get(coin) ?? (held && { type: held.type, value: held.value }) ?? DEFAULT_LEVERAGE
    return { leverage, maxTradeSzs: ["0.0", "0.0"], availableToTrade: ["0.0", "0.0"] }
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

  /** Whether a test set up `address` (any case), so the venue knows it. */
  knows(address: string): boolean {
    return this.#known.has(address.toLowerCase())
  }

  /** What the venue answers for `address`: the account a test set up, else one it has never seen. */
  read(address: string): FakeAccount {
    return this.#known.get(address.toLowerCase()) ?? new FakeAccount(this.#tokens, false)
  }
}
