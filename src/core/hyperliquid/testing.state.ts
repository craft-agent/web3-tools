/** USDC's `tokenId` on the venue: `0x` and 32 hex digits, the shape every spot token's has. */
const USDC_HEX_ID = "0x6d1e7cde53ba9467b783cb7c530ce054"

const OWN_DEX_MARKETS = ["BTC", "ETH", "SOL"]
const DEX_PREFIX_SEPARATOR = ":"
const DEFAULT_SZ_DECIMALS = 4
const DEFAULT_MAX_LEVERAGE = 20
const DEFAULT_WEI_DECIMALS = 8
const ADDRESS_DIGITS = 40
const TOKEN_ID_DIGITS = 32

/** One spot token as the venue lists it in `spotMeta`; its `index` is not its place in the list. */
export type FakeToken = {
  name: string
  index: number
  szDecimals: number
  weiDecimals: number
  tokenId: string
  isCanonical: boolean
  evmContract: string | null
  fullName: string | null
}

/** A token to add: its name, and whatever else a test needs to set; the rest has a default. */
export type FakeTokenInput = Partial<FakeToken> & { name: string }

/** One market of a dex's universe as the venue lists it in `allPerpMetas`. */
export type FakeMarket = {
  name: string
  szDecimals: number
  maxLeverage: number
  marginTableId: number
  isDelisted?: boolean
  onlyIsolated?: boolean
}

/**
 * A market to add to a dex: a coin (`GOLD`, which a builder dex lists as `xyz:GOLD`), or an object that says more.
 * `verbatim` lists `name` exactly as given, which is how a test makes a market the venue would never list.
 */
export type FakeMarketInput = string | { name: string; delisted?: boolean; onlyIsolated?: boolean; verbatim?: boolean }

/** One dex of `perpDexs` with its meta; the venue's own dex has no name and no full name. */
export type FakeDex = {
  name: string | null
  fullName: string | null
  deployer: string | null
  oracleUpdater: string | null
  feeRecipient: string | null
  collateralToken: number
  markets: FakeMarket[]
}

/** A builder dex to add. */
export type FakeDexInput = {
  name: string
  fullName?: string
  deployer?: string
  oracleUpdater?: string | null
  feeRecipient?: string | null
  /** The spot token's index its margin is held in; USDC (0) by default. */
  collateralToken?: number
  markets?: readonly FakeMarketInput[]
}

function marketOf(dexName: string | null, input: FakeMarketInput): FakeMarket {
  const spec = typeof input === "string" ? { name: input } : input
  const verbatim = "verbatim" in spec && spec.verbatim === true
  const name = dexName === null || verbatim ? spec.name : `${dexName}${DEX_PREFIX_SEPARATOR}${spec.name}`
  const market: FakeMarket = {
    name,
    szDecimals: DEFAULT_SZ_DECIMALS,
    maxLeverage: DEFAULT_MAX_LEVERAGE,
    marginTableId: 0,
  }
  if ("delisted" in spec && spec.delisted) market.isDelisted = true
  if ("onlyIsolated" in spec && spec.onlyIsolated) market.onlyIsolated = true
  return market
}

function hexOf(value: number, digits: number): string {
  return `0x${value.toString(16).padStart(digits, "0")}`
}

/**
 * What one network of the venue knows: its spot tokens and its perp dexs, which start as the venue's own dex with a
 * few markets and USDC as token 0. Builders add to it and `perpDexs()`, `allPerpMetas()` and `spotMeta()` give the
 * venue's answers from it; a layer that adds a request type adds its state and its answer here.
 */
export class FakeNetworkState {
  readonly tokens: FakeToken[] = []
  readonly dexs: FakeDex[] = []
  #addresses = 0

  constructor() {
    this.addToken({ name: "USDC", index: 0, tokenId: USDC_HEX_ID, szDecimals: 8, isCanonical: true })
    this.dexs.push({
      name: null,
      fullName: null,
      deployer: null,
      oracleUpdater: null,
      feeRecipient: null,
      collateralToken: 0,
      markets: OWN_DEX_MARKETS.map((coin) => marketOf(null, coin)),
    })
  }

  /** The next address nothing else has, in lower case as the venue writes them. */
  nextAddress(): string {
    this.#addresses += 1
    return hexOf(this.#addresses, ADDRESS_DIGITS)
  }

  /** Adds a spot token; its index is the next one after the highest unless given, so it is not its place in the list. */
  addToken(input: FakeTokenInput): this {
    const index = input.index ?? Math.max(-1, ...this.tokens.map((token) => token.index)) + 1
    this.tokens.push({
      szDecimals: DEFAULT_SZ_DECIMALS,
      weiDecimals: DEFAULT_WEI_DECIMALS,
      tokenId: hexOf(index + 1, TOKEN_ID_DIGITS),
      isCanonical: false,
      evmContract: null,
      fullName: null,
      ...input,
      index,
    })
    return this
  }

  /** Replaces the markets of the venue's own dex. */
  setOwnMarkets(markets: readonly FakeMarketInput[]): this {
    this.dexs[0]!.markets = markets.map((market) => marketOf(null, market))
    return this
  }

  /** Adds a builder dex after the others; its index is its place in `dexs`. */
  addDex(input: FakeDexInput): this {
    this.dexs.push({
      name: input.name,
      fullName: input.fullName ?? `${input.name} dex`,
      deployer: input.deployer ?? this.nextAddress(),
      oracleUpdater: input.oracleUpdater ?? null,
      feeRecipient: input.feeRecipient ?? null,
      collateralToken: input.collateralToken ?? 0,
      markets: (input.markets ?? []).map((market) => marketOf(input.name, market)),
    })
    return this
  }

  /** The answer to `perpDexs`: `null` for the own dex, then the builders, with keys a reader does not use. */
  perpDexs(): unknown[] {
    return this.dexs.map((dex) =>
      dex.name === null
        ? null
        : {
            name: dex.name,
            fullName: dex.fullName,
            deployer: dex.deployer,
            oracleUpdater: dex.oracleUpdater,
            feeRecipient: dex.feeRecipient,
            subDeployers: [],
            assetToStreamingOiCap: [],
            assetToFundingMultiplier: [],
          },
    )
  }

  /** The answer to `allPerpMetas`: one meta for each dex, in the order of `perpDexs`. */
  allPerpMetas(): unknown[] {
    return this.dexs.map((dex) => ({
      universe: dex.markets,
      marginTables: [],
      collateralToken: dex.collateralToken,
    }))
  }

  /** The answer to `spotMeta`: the tokens in the order they were added, and no pairs. */
  spotMeta(): unknown {
    return { tokens: this.tokens, universe: [] }
  }
}
