const DEX_PREFIX_SEPARATOR = ":"
const SUM_DECIMALS = 2

/** A position to add: its signed size (negative is short) and whatever else a test needs; the rest has a default. */
export type FakePositionInput = {
  size: string
  entry?: string
  value?: string
  pnl?: string
  /** The venue's return on equity, a fraction. */
  roe?: string
  liquidation?: string | null
  marginUsed?: string
  maxLeverage?: number
  leverage?: { type: "cross" | "isolated"; value: number; rawUsd?: string }
  funding?: { allTime: string; sinceOpen: string; sinceChange: string }
}

/** The figures of one dex's account that a test may set; those left out are derived from the positions or are 0. */
export type FakePerpSummary = {
  accountValue?: string
  withdrawable?: string
  rawUsd?: string
  positionNotional?: string
  marginUsed?: string
  maintenanceMargin?: string
}

/** The dex a coin belongs to: its prefix on a builder dex (`xyz:GOLD`), `null` for the venue's own dex. */
export function dexOfCoin(coin: string): string | null {
  const place = coin.indexOf(DEX_PREFIX_SEPARATOR)
  return place < 0 ? null : coin.slice(0, place)
}

function positionAnswer(coin: string, input: FakePositionInput): unknown {
  const leverage = input.leverage ?? { type: "cross", value: 10 }
  return {
    type: "oneWay",
    position: {
      coin,
      szi: input.size,
      entryPx: input.entry ?? "100.0",
      positionValue: input.value ?? "1000.0",
      unrealizedPnl: input.pnl ?? "0.0",
      returnOnEquity: input.roe ?? "0.0",
      liquidationPx: input.liquidation === undefined ? null : input.liquidation,
      marginUsed: input.marginUsed ?? "100.0",
      maxLeverage: input.maxLeverage ?? 20,
      leverage,
      cumFunding: input.funding ?? { allTime: "0.0", sinceOpen: "0.0", sinceChange: "0.0" },
    },
  }
}

function total(positions: readonly [string, FakePositionInput][], pick: (input: FakePositionInput) => string): string {
  return positions.reduce((sum, [, input]) => sum + Number(pick(input)), 0).toFixed(SUM_DECIMALS)
}

/**
 * The answer to `clearinghouseState` for one dex: the positions in the order given, and margin summaries that are
 * the sums of their values and margins unless `summary` sets them, with an account value and a withdrawable of 0.
 */
export function fakePerpStateAnswer(
  positions: readonly [string, FakePositionInput][],
  summary: FakePerpSummary,
  now: number,
): unknown {
  const marginUsed = summary.marginUsed ?? total(positions, (input) => input.marginUsed ?? "100.0")
  const margin = {
    accountValue: summary.accountValue ?? "0.0",
    totalNtlPos: summary.positionNotional ?? total(positions, (input) => input.value ?? "1000.0"),
    totalRawUsd: summary.rawUsd ?? "0.0",
    totalMarginUsed: marginUsed,
  }
  return {
    marginSummary: margin,
    crossMarginSummary: margin,
    crossMaintenanceMarginUsed: summary.maintenanceMargin ?? "0.0",
    withdrawable: summary.withdrawable ?? "0.0",
    time: now,
    assetPositions: positions.map(([coin, input]) => positionAnswer(coin, input)),
  }
}
