import { FakeAccounts, type FakeAccount } from "./testing.account"
import { FakeExchange } from "./testing.exchange"
import {
  FAKE_STALE_COIN,
  perpFigures,
  spotFigures,
  type FakeFigures,
  type FakePair,
  type FakePairInput,
  type FakeSpotFigures,
  type FakeTokenRef,
} from "./testing.figures"
import { FakeMarketData } from "./testing.market"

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
  evmContract: { address: string; evm_extra_wei_decimals: number } | null
  fullName: string | null
}

/** A token to add: its name, and whatever else a test needs to set; the rest has a default. */
export type FakeTokenInput = Partial<FakeToken> & { name: string }

/** One market of a dex's universe as the venue lists it in `allPerpMetas` and `metaAndAssetCtxs`. */
export type FakeMarket = {
  name: string
  szDecimals: number
  maxLeverage: number
  marginTableId: number
  isDelisted?: boolean
  onlyIsolated?: boolean
  marginMode?: string
}

/**
 * A market to add to a dex: a coin (`GOLD`, which a builder dex lists as `xyz:GOLD`), or an object that says more.
 * `verbatim` lists `name` exactly as given, which is how a test makes a market the venue would never list;
 * `figures` sets what differs from the default figures, and `marginMode` the venue's word for it.
 */
export type FakeMarketInput =
  | string
  | {
      name: string
      delisted?: boolean
      onlyIsolated?: boolean
      marginMode?: string
      szDecimals?: number
      maxLeverage?: number
      figures?: Partial<FakeFigures>
      verbatim?: boolean
    }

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
  if ("marginMode" in spec && spec.marginMode !== undefined) market.marginMode = spec.marginMode
  if ("szDecimals" in spec && spec.szDecimals !== undefined) market.szDecimals = spec.szDecimals
  if ("maxLeverage" in spec && spec.maxLeverage !== undefined) market.maxLeverage = spec.maxLeverage
  return market
}

function hexOf(value: number, digits: number): string {
  return `0x${value.toString(16).padStart(digits, "0")}`
}

/**
 * What one network of the venue knows: its spot tokens and pairs and its perp dexs, which start as the venue's own dex
 * with a few markets and USDC as token 0. Builders add to it and `perpDexs()`, `allPerpMetas()`, `spotMeta()`,
 * `metaAndAssetCtxs()` and `spotMetaAndAssetCtxs()` give the venue's answers from it; a layer that adds a request type
 * adds its state and its answer here.
 */
export class FakeNetworkState {
  readonly tokens: FakeToken[] = []
  readonly dexs: FakeDex[] = []
  readonly pairs: FakePair[] = []
  /** The figures of the pairs added and of the extra entries, in the order they were added. */
  readonly spotCtxs: FakeSpotFigures[] = []
  /** The books, listing times, candles and funding of the markets; its coins are the names the dexs and pairs hold. */
  readonly market = new FakeMarketData()
  /** The accounts a test set up, by address; an address it did not set up is one the venue has never seen. */
  readonly accounts = new FakeAccounts(() => this.tokens)
  /** The venue's `/exchange` on this network: the nonces it has taken, and the faults a test injected. */
  readonly exchange = new FakeExchange()
  #addresses = 0
  readonly #figures = new Map<FakeMarket, Partial<FakeFigures>>()
  readonly #ctxLengthChange = new Map<string | null, number>()

  constructor() {
    this.addToken({ name: "USDC", index: 0, tokenId: USDC_HEX_ID, szDecimals: 8, isCanonical: true })
    this.dexs.push({
      name: null,
      fullName: null,
      deployer: null,
      oracleUpdater: null,
      feeRecipient: null,
      collateralToken: 0,
      markets: OWN_DEX_MARKETS.map((coin) => this.#market(null, coin)),
    })
  }

  #market(dexName: string | null, input: FakeMarketInput): FakeMarket {
    const market = marketOf(dexName, input)
    if (typeof input !== "string" && input.figures) this.#figures.set(market, input.figures)
    return market
  }

  /** The next address nothing else has, in lower case as the venue writes them. */
  nextAddress(): string {
    this.#addresses += 1
    return hexOf(this.#addresses, ADDRESS_DIGITS)
  }

  /** The account at `address` (any case), made on first use; see {@link FakeAccount}. */
  account(address: string): FakeAccount {
    return this.accounts.account(address)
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
    this.dexs[0]!.markets = markets.map((market) => this.#market(null, market))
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
      markets: (input.markets ?? []).map((market) => this.#market(input.name, market)),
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

  /**
   * Makes the figures of the dex named `dexName` (`null` for the own dex) disagree with its universe: `change` fewer
   * entries when negative, or that many more (the last repeated) when positive. This is how a test breaks the lengths.
   */
  changeCtxLength(dexName: string | null, change: number): this {
    this.#ctxLengthChange.set(dexName, change)
    return this
  }

  /** The answer to `metaAndAssetCtxs`: `[meta, figures]` of the dex `dexName` names, `undefined` for an unknown dex. */
  metaAndAssetCtxs(dexName: string | null): unknown {
    const dex = this.dexs.find((entry) => entry.name === dexName)
    if (!dex) return undefined
    const figures = dex.markets.map((market) =>
      perpFigures(market.isDelisted === true, { ...this.#figures.get(market), ...this.market.pricesOf(market.name) }),
    )
    const change = this.#ctxLengthChange.get(dexName) ?? 0
    const last = figures.at(-1)
    const sized = change < 0 ? figures.slice(0, change) : [...figures, ...(last ? Array(change).fill(last) : [])]
    return [{ universe: dex.markets, marginTables: [], collateralToken: dex.collateralToken }, sized]
  }

  /** The answer to `spotMeta`: the tokens in the order they were added, and the pairs in the order they were added. */
  spotMeta(): unknown {
    return { tokens: this.tokens, universe: this.pairs }
  }

  #token(ref: FakeTokenRef): number {
    if (typeof ref === "number") return ref
    const named = this.tokens.filter((token) => token.name === ref)
    if (named.length !== 1)
      throw new Error(`The fake holds ${named.length} tokens named ${ref}; name one by its index.`)
    return named[0]!.index
  }

  /** Adds a spot pair; see {@link FakePairInput}. Its index is the next after the highest, so it is not its place. */
  addPair(input: FakePairInput): this {
    const index = input.index ?? Math.max(-1, ...this.pairs.map((pair) => pair.index)) + 1
    const name = input.name ?? `@${index}`
    this.pairs.push({
      name,
      tokens: [this.#token(input.base), this.#token(input.quote)],
      index,
      isCanonical: input.isCanonical ?? false,
    })
    if (input.noCtx !== true) this.spotCtxs.push(spotFigures(name, input.ctx))
    return this
  }

  /** Adds figures for a pair the venue no longer lists, as it still returns some. */
  addUnlistedCtx(coin: string, ctx: Partial<Omit<FakeSpotFigures, "coin">> = {}): this {
    this.spotCtxs.push(spotFigures(coin, ctx))
    return this
  }

  /**
   * The answer to `spotMetaAndAssetCtxs`: `[spotMeta, figures]`, the figures in the reverse of the order they were
   * added, after one entry for a pair that is not listed, so no pair's figures are where its place would put them.
   */
  spotMetaAndAssetCtxs(): unknown {
    const figures = [...this.spotCtxs].reverse().map((ctx) => ({ ...ctx, ...this.market.pricesOf(ctx.coin) }))
    return [this.spotMeta(), [spotFigures(FAKE_STALE_COIN), ...figures]]
  }
}
