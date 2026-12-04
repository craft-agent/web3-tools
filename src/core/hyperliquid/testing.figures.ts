/** One perp market's figures as the venue lists them in `metaAndAssetCtxs`: decimal strings, which carry no name. */
export type FakeFigures = {
  funding: string
  openInterest: string
  oraclePx: string
  markPx: string
  midPx: string | null
  premium: string | null
  prevDayPx: string
  dayNtlVlm: string
  dayBaseVlm: string
  impactPxs: [string, string] | null
}

/** One entry of `spotMetaAndAssetCtxs`' figures, which is found by its `coin` (a pair's name). */
export type FakeSpotFigures = {
  coin: string
  markPx: string
  midPx: string | null
  prevDayPx: string
  dayNtlVlm: string
  dayBaseVlm: string
  circulatingSupply: string
  totalSupply: string
}

/** One spot pair as the venue lists it in `spotMeta`; its `index` is not its place in the list. */
export type FakePair = {
  name: string
  tokens: [number, number]
  index: number
  isCanonical: boolean
}

/** A token of a pair: its index, or its name when exactly one token has it. */
export type FakeTokenRef = number | string

/**
 * A pair to add. Its figures are the defaults with `ctx` over them, and `noCtx` gives none, as for a pair the venue
 * lists but has no figures for. `index` and `name` default to the next free index and `@<index>`.
 */
export type FakePairInput = {
  base: FakeTokenRef
  quote: FakeTokenRef
  index?: number
  name?: string
  isCanonical?: boolean
  ctx?: Partial<Omit<FakeSpotFigures, "coin">>
  noCtx?: boolean
}

/** Figures with a name no pair has, which the venue keeps listing: the figures hold more entries than the pairs. */
export const FAKE_STALE_COIN = "@9999"

/** A market's figures: the defaults, with `midPx`, `premium` and `impactPxs` null for a delisted market, then `overrides`. */
export function perpFigures(delisted: boolean, overrides: Partial<FakeFigures> = {}): FakeFigures {
  return {
    funding: "0.0000125",
    openInterest: "1000.5",
    oraclePx: "100.1",
    markPx: "100.2",
    midPx: delisted ? null : "100.25",
    premium: delisted ? null : "0.0001",
    prevDayPx: "99.2",
    dayNtlVlm: "1000000.5",
    dayBaseVlm: "10000.5",
    impactPxs: delisted ? null : ["100.2", "100.3"],
    ...overrides,
  }
}

/** A pair's figures under its `coin`: the defaults, then `overrides`. */
export function spotFigures(coin: string, overrides: Partial<Omit<FakeSpotFigures, "coin">> = {}): FakeSpotFigures {
  return {
    markPx: "1.5",
    midPx: "1.5",
    prevDayPx: "1.4",
    dayNtlVlm: "50000.5",
    dayBaseVlm: "30000.5",
    circulatingSupply: "1000000",
    totalSupply: "1000000",
    ...overrides,
    coin,
  }
}
