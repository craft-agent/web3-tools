/** The most funding payments the fake answers `userFunding` with in one response. */
export const FAKE_PAYMENTS_CAP = 500

/** The most updates the fake answers `userNonFundingLedgerUpdates` with in one response, unless a test sets another. */
export const FAKE_LEDGER_CAP = 2000

const HOUR = 3_600_000

/** The addresses the fake's sample deltas name, in the lower case the venue writes. */
const PARTY = `0x${"aa".repeat(20)}`
const OTHER_PARTY = `0x${"bb".repeat(20)}`
const VAULT = `0x${"cc".repeat(20)}`

const SEND = {
  user: PARTY,
  destination: OTHER_PARTY,
  sourceDex: "",
  destinationDex: "spot",
  token: "USDC",
  amount: "10.0",
  usdcValue: "10.0",
  fee: "0.0",
  nativeTokenFee: "0.0",
  nonce: 1_700_000_000_002,
  feeToken: "USDC",
}

const VAULT_UPDATE = { vault: VAULT, usdc: "100.0" }

/** A typical delta of each type of ledger update the venue is seen to give, and one type it does not give (yet). */
const SAMPLE_DELTAS: Readonly<Record<string, Record<string, unknown>>> = {
  deposit: { usdc: "100.0" },
  withdraw: { usdc: "50.0", nonce: 1_700_000_000_000, fee: "1.0" },
  accountClassTransfer: { usdc: "25.0", toPerp: true },
  internalTransfer: { usdc: "10.0", user: PARTY, destination: OTHER_PARTY, fee: "0.0" },
  subAccountTransfer: { usdc: "5.0", user: PARTY, destination: OTHER_PARTY },
  spotTransfer: {
    token: "HYPE",
    amount: "2.5",
    usdcValue: "75.0",
    user: PARTY,
    destination: OTHER_PARTY,
    fee: "0.0",
    nativeTokenFee: "0.0",
    nonce: 1_700_000_000_001,
    feeToken: "HYPE",
  },
  send: SEND,
  cStakingTransfer: { token: "HYPE", amount: "3.0", isDeposit: true },
  spotGenesis: { token: "PURR", amount: "1000.0" },
  liquidation: {
    liquidatedNtlPos: "1500.0",
    accountValue: "120.0",
    leverageType: "Cross",
    liquidatedPositions: [{ coin: "BTC", szi: "0.02" }],
  },
  vaultCreate: VAULT_UPDATE,
  vaultDeposit: VAULT_UPDATE,
  vaultDistribution: VAULT_UPDATE,
  vaultWithdraw: {
    vault: VAULT,
    user: PARTY,
    requestedUsd: "50.0",
    commission: "1.0",
    closingCost: "0.5",
    basis: "45.0",
    netWithdrawnUsd: "48.5",
  },
  vaultLeaderCommission: { user: PARTY, usdc: "2.0" },
  rewardsClaim: { amount: "4.0" },
  futureUpdate: { widget: "gear", count: 3 },
}

/** The types `fakeLedgerDelta` has a sample of, the unknown one last. */
export const FAKE_LEDGER_TYPES: readonly string[] = Object.keys(SAMPLE_DELTAS)

/** A delta of `type`: its sample fields, with `fields` over them; a type with no sample has only `fields`. */
export function fakeLedgerDelta(
  type: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> & { type: string } {
  return { type, ...(Object.hasOwn(SAMPLE_DELTAS, type) ? SAMPLE_DELTAS[type] : {}), ...fields }
}

/** A funding payment to add: the coin, its time in milliseconds and the signed amount, with defaults for the rest. */
export type FakePaymentInput = {
  coin: string
  time: number
  /** The venue's `usdc`: negative is paid by the account. */
  usdc: string
  /** The signed position; `1.0` by default. */
  size?: string
  rate?: string
  /** `1` by default; `null` gives none. */
  samples?: number | null
}

/** A run of funding payments: `count` of them an hour apart from `from`, each `usdc`. */
export type FakePaymentRun = Omit<FakePaymentInput, "time"> & { count: number; from: number }

/** One funding row as the venue writes it. */
type PaymentJson = { time: number; hash: string; delta: Record<string, unknown> }

/** The funding payments of one account, which `userFunding` answers oldest first, at most {@link FAKE_PAYMENTS_CAP}. */
export class FakePayments {
  readonly #rows: PaymentJson[] = []

  add(input: FakePaymentInput): void {
    const samples = input.samples === undefined ? 1 : input.samples
    this.#rows.push({
      time: input.time,
      hash: `0x${"0".repeat(64)}`,
      delta: {
        type: "funding",
        coin: input.coin,
        usdc: input.usdc,
        szi: input.size ?? "1.0",
        fundingRate: input.rate ?? "0.0000125",
        ...(samples === null ? {} : { nSamples: samples }),
      },
    })
  }

  addRun(run: FakePaymentRun): void {
    const { count, from, ...input } = run
    for (let place = 0; place < count; place++) this.add({ ...input, time: from + place * HOUR })
  }

  /** The answer to `userFunding`: the payments from `start` to `end`, both inclusive, oldest first. */
  answer(start: number, end: number): unknown[] {
    return [...this.#rows]
      .sort((a, b) => a.time - b.time)
      .filter((row) => row.time >= start && row.time <= end)
      .slice(0, FAKE_PAYMENTS_CAP)
  }
}

/** One ledger update to add: its time in milliseconds and a delta (see `fakeLedgerDelta`). */
export type FakeLedgerInput = { time: number; delta: Record<string, unknown> & { type: string }; hash?: string }

/** The non-funding ledger updates of one account, which `userNonFundingLedgerUpdates` answers oldest first, at most a settable cap. */
export class FakeLedger {
  readonly #updates: Required<FakeLedgerInput>[] = []
  #cap = FAKE_LEDGER_CAP

  add(input: FakeLedgerInput): void {
    this.#updates.push({ hash: `0x${(this.#updates.length + 1).toString(16).padStart(64, "0")}`, ...input })
  }

  /** Sets the most updates a response holds. */
  setCap(cap: number): void {
    this.#cap = cap
  }

  /** The answer to `userNonFundingLedgerUpdates`: the updates from `start` to `end`, both inclusive, oldest first. */
  answer(start: number, end: number): unknown[] {
    return [...this.#updates]
      .sort((a, b) => a.time - b.time)
      .filter((update) => update.time >= start && update.time <= end)
      .slice(0, this.#cap)
  }
}

/** The series of one period of the portfolio: `[time in milliseconds, figure]` points of the two histories, and a volume. */
export type FakePeriodSeries = {
  accountValue: readonly (readonly [number, string])[]
  pnl: readonly (readonly [number, string])[]
  /** `0.0` by default. */
  volume?: string
}

/** The periods the venue gives, in its order. */
const PORTFOLIO_PERIODS = ["day", "week", "month", "allTime", "perpDay", "perpWeek", "perpMonth", "perpAllTime"]

/**
 * The portfolio of one account: every period of the venue with empty histories and a volume of `0.0` (what an address
 * it has never seen gets too), unless a test sets a period's series (`set`, which may name a period the venue does not
 * have, listed after the others) or takes a period out of the answer (`drop`).
 */
export class FakePortfolio {
  readonly #series = new Map<string, FakePeriodSeries>()
  readonly #dropped = new Set<string>()

  set(period: string, series: FakePeriodSeries): void {
    this.#series.set(period, series)
    this.#dropped.delete(period)
  }

  drop(period: string): void {
    this.#dropped.add(period)
  }

  /** The answer to `portfolio`: `[period, series]` pairs. */
  answer(): unknown[] {
    const extra = [...this.#series.keys()].filter((period) => !PORTFOLIO_PERIODS.includes(period))
    return [...PORTFOLIO_PERIODS, ...extra]
      .filter((period) => !this.#dropped.has(period))
      .map((period) => {
        const series = this.#series.get(period)
        return [
          period,
          {
            accountValueHistory: series?.accountValue ?? [],
            pnlHistory: series?.pnl ?? [],
            vlm: series?.volume ?? "0.0",
          },
        ]
      })
  }
}
