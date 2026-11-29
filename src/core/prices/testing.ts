import { EVM_CHAINS } from "../chains/evm"
import { fakeHttp, routeKey, type FakeHttpAnswer, type FakeHttpHandler, type FakeHttpRequest } from "../http/testing"
import type { FetchLike } from "../http/transport"

/** Where the fake CoinGecko answers. */
export const COINGECKO_HOST = "api.coingecko.com"

const API = "/api/v3"
const PRICE_ERROR = 10012
const BAD_KEY = 401
const BAD_REQUEST = 400

/** A failure the fake answers: an HTTP status (429 for a rate limit), or no answer at all. */
export type PriceFailure = number | "timeout"

/** What the fake says of a price; every part but `usd` is optional. */
export type FakePriceEntry = {
  usd: number
  marketCap?: number
  change?: number
  /** Seconds since the epoch; a fixed time by default. */
  updatedAt?: number
}

/** A coin of the fake's search results or coin list. */
export type FakeCoin = {
  id: string
  name: string
  symbol: string
  rank?: number | null
  platforms?: Record<string, string>
}

/** The endpoints a failure may be set on; `all` is every one. */
export type FakeEndpoint = "price" | "token" | "search" | "list" | "all"

/** The time the fake gives a price unless a test sets one. */
export const FAKE_UPDATED_AT = 1_700_000_000

function entryBody(entry: FakePriceEntry): Record<string, number> {
  return {
    usd: entry.usd,
    ...(entry.marketCap === undefined ? {} : { usd_market_cap: entry.marketCap }),
    ...(entry.change === undefined ? {} : { usd_24h_change: entry.change }),
    last_updated_at: entry.updatedAt ?? FAKE_UPDATED_AT,
  }
}

/** The one platform whose addresses the fake tells apart by case, as CoinGecko does Solana's. */
const CASE_SENSITIVE_PLATFORM = "solana"

function listOf(value: string | undefined, caseSensitive = false): string[] {
  return value ? value.split(",").map((item) => (caseSensitive ? item : item.toLowerCase())) : []
}

function tokenKey(platform: string, address: string): string {
  return `${platform}:${platform === CASE_SENSITIVE_PLATFORM ? address : address.toLowerCase()}`
}

/**
 * A stand-in for CoinGecko's v3 API on `fakeHttp`: it holds coin and token prices, search results and the coin list,
 * answers an id or an address it does not hold with nothing (as the real one does), can fail an endpoint with a
 * status or never answer, refuses a key other than `accepts`, and records every request, headers and query included.
 */
export class FakeCoinGecko {
  /** The key it accepts in `x-cg-demo-api-key`; any other, and none at all, is refused with 401. Unset, it accepts anything. */
  accepts: string | undefined
  /** The most addresses `/simple/token_price` takes at once, refused above that with 400 as the keyless tier does. Unset, no limit. */
  tokenLimit: number | undefined
  readonly fetch: FetchLike
  readonly requests: FakeHttpRequest[]
  readonly #routes: Record<string, FakeHttpHandler> = {}
  readonly #coins = new Map<string, FakePriceEntry>()
  readonly #tokens = new Map<string, FakePriceEntry>()
  readonly #searches = new Map<string, FakeCoin[]>()
  #list: FakeCoin[] = []
  readonly #failures = new Map<FakeEndpoint, PriceFailure>()

  constructor() {
    const platforms = EVM_CHAINS.flatMap((chain) => ("coingecko" in chain ? [chain.coingecko.platform] : []))
    this.#routes[routeKey("GET", COINGECKO_HOST, `${API}/simple/price`)] = (_url, request) =>
      this.#answer("price", request, () => this.#prices(request))
    this.#routes[routeKey("GET", COINGECKO_HOST, `${API}/search`)] = (_url, request) =>
      this.#answer("search", request, () => this.#search(request))
    this.#routes[routeKey("GET", COINGECKO_HOST, `${API}/coins/list`)] = (_url, request) =>
      this.#answer("list", request, () => this.#coinList())
    for (const platform of [...new Set(platforms), "solana"]) {
      this.#routes[routeKey("GET", COINGECKO_HOST, `${API}/simple/token_price/${platform}`)] = (_url, request) =>
        this.#answer("token", request, () => this.#tokenPrices(platform, request))
    }
    const http = fakeHttp(this.#routes)
    this.fetch = http.fetch
    this.requests = http.requests
  }

  /** Gives the coin `id` (`ethereum`) a price. */
  addCoin(id: string, entry: FakePriceEntry): this {
    this.#coins.set(id, entry)
    return this
  }

  /** Gives the token at `address` on `platform` (`ethereum`, `base`, `solana`) a price; Solana's addresses keep their case. */
  addToken(platform: string, address: string, entry: FakePriceEntry): this {
    this.#tokens.set(tokenKey(platform, address), entry)
    return this
  }

  /** Makes `/search` answer `coins` for `query` (in any case), in the order given. */
  addSearch(query: string, coins: FakeCoin[]): this {
    this.#searches.set(query.toLowerCase(), coins)
    return this
  }

  /** Sets the coin list `/coins/list?include_platform=true` answers. */
  setCoinList(coins: FakeCoin[]): this {
    this.#list = coins
    return this
  }

  /** Makes every call to `endpoint` fail as `failure` says; `undefined` takes the failure away. */
  fail(endpoint: FakeEndpoint, failure: PriceFailure | undefined): this {
    if (failure === undefined) this.#failures.delete(endpoint)
    else this.#failures.set(endpoint, failure)
    return this
  }

  /** The requests to the paths that end in `suffix`, in order. */
  requestsTo(suffix: string): FakeHttpRequest[] {
    return this.requests.filter((request) => request.path.endsWith(suffix))
  }

  #answer(
    endpoint: Exclude<FakeEndpoint, "all">,
    request: FakeHttpRequest,
    answer: () => FakeHttpAnswer,
  ): FakeHttpAnswer {
    const failure = this.#failures.get(endpoint) ?? this.#failures.get("all")
    if (failure !== undefined) return failure === "timeout" ? "timeout" : { status: failure }
    if (this.accepts !== undefined && request.headers["x-cg-demo-api-key"] !== this.accepts) return { status: BAD_KEY }
    return answer()
  }

  #prices(request: FakeHttpRequest): FakeHttpAnswer {
    const body = Object.fromEntries(
      listOf(request.query.ids).flatMap((id) => {
        const entry = this.#coins.get(id)
        return entry ? [[id, entryBody(entry)]] : []
      }),
    )
    return { json: body }
  }

  #tokenPrices(platform: string, request: FakeHttpRequest): FakeHttpAnswer {
    const addresses = listOf(request.query.contract_addresses, platform === CASE_SENSITIVE_PLATFORM)
    if (this.tokenLimit !== undefined && addresses.length > this.tokenLimit) {
      const message = `Number of contract addresses in the request exceeds the allowed limit of ${this.tokenLimit} contract address.`
      return { status: BAD_REQUEST, body: { error_code: PRICE_ERROR, status: { error_message: message } } }
    }
    const body = Object.fromEntries(
      addresses.flatMap((address) => {
        const entry = this.#tokens.get(tokenKey(platform, address))
        return entry ? [[address, entryBody(entry)]] : []
      }),
    )
    return { json: body }
  }

  #search(request: FakeHttpRequest): FakeHttpAnswer {
    const coins = this.#searches.get((request.query.query ?? "").toLowerCase()) ?? []
    return {
      json: {
        coins: coins.map(({ id, name, symbol, rank }) => ({
          id,
          name,
          api_symbol: id,
          symbol,
          market_cap_rank: rank ?? null,
          thumb: "",
          large: "",
        })),
      },
    }
  }

  #coinList(): FakeHttpAnswer {
    return {
      json: this.#list.map(({ id, name, symbol, platforms }) => ({
        id,
        symbol: symbol.toLowerCase(),
        name,
        platforms: platforms ?? {},
      })),
    }
  }
}

/** Where the fake Jupiter answers. */
export const JUPITER_HOST = "api.jup.ag"

/** The most mints the real `/price/v3` takes in one request; the fake refuses more with 400. */
const JUPITER_MAX_IDS = 50

/** What the fake says of a Jupiter price; every part but `usdPrice` is optional. */
export type FakeJupiterEntry = {
  usdPrice: number
  /** The liquidity in USD behind the price. */
  liquidity?: number
  /** The 24 hour change in percent. */
  priceChange24h?: number
}

/**
 * A stand-in for Jupiter's Price API v3 on `fakeHttp`: it holds prices by mint (case-sensitive), leaves out a mint it
 * holds none for (as the real one does), refuses more than 50 ids with 400, can fail with a status or never answer, and
 * records every request.
 */
export class FakeJupiter {
  readonly fetch: FetchLike
  readonly requests: FakeHttpRequest[]
  readonly #prices = new Map<string, FakeJupiterEntry>()
  #failure: PriceFailure | undefined

  constructor() {
    const http = fakeHttp({
      [routeKey("GET", JUPITER_HOST, "/price/v3")]: (_url, request) => this.#answer(request),
    })
    this.fetch = http.fetch
    this.requests = http.requests
  }

  /** Gives the token at `mint` a price. */
  addToken(mint: string, entry: FakeJupiterEntry): this {
    this.#prices.set(mint, entry)
    return this
  }

  /** Makes every call fail as `failure` says; `undefined` takes the failure away. */
  fail(failure: PriceFailure | undefined): this {
    this.#failure = failure
    return this
  }

  #answer(request: FakeHttpRequest): FakeHttpAnswer {
    if (this.#failure !== undefined) return this.#failure === "timeout" ? "timeout" : { status: this.#failure }
    const ids = request.query.ids?.split(",") ?? []
    if (ids.length > JUPITER_MAX_IDS) return { status: BAD_REQUEST }
    const priced = ids.flatMap((mint) => {
      const entry = this.#prices.get(mint)
      return entry === undefined ? [] : [[mint, { blockId: 1, decimals: 6, ...entry }] as const]
    })
    return { json: Object.fromEntries(priced) }
  }
}
