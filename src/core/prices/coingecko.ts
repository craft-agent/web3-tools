import { ToolError, isAbortError } from "../errors"
import { HttpService } from "../http/client"
import type { ClientOptions } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import { COINGECKO_KEY_VARIABLE, keyFrom } from "../rpc/providers"
import { TtlCache } from "./cache"
import { isoSeconds, percentOf, priceText, totalText } from "./format"
import { notReadPrice, PRICE_SOURCE, UNPRICED, type Price } from "./schema"

/** What a price lookup is given: the HTTP client's options, and a clock for tests. */
export type PriceDeps = ClientOptions & { now?: () => number }

/** CoinGecko's public API, v3: https://docs.coingecko.com/reference/introduction */
const COINGECKO_BASE = "https://api.coingecko.com/api/v3"

/** The header that carries the Demo key (https://docs.coingecko.com/demo/reference/authentication). */
const KEY_HEADER = "x-cg-demo-api-key"

/** A price is kept this long, so one question asked twice in a minute is asked of CoinGecko once. */
const PRICE_TTL_MS = 60_000

const PRICE_CACHE_ENTRIES = 2_000

/** The most ids one `/simple/price` request names, so the URL stays short. */
const COINS_PER_REQUEST = 100

/**
 * The most contract addresses one `/simple/token_price` request names. CoinGecko documents up to 515 on the Demo plan; a
 * request without a key is refused above 1 address (its reply says "exceeds the allowed limit of 1 contract
 * address", seen on 2026-11-29), so a keyless call asks for one at a time.
 */
const TOKENS_PER_REQUEST = 100
const TOKENS_PER_REQUEST_KEYLESS = 1

/**
 * The most `/simple/token_price` requests one `tokenPrices` call makes without a key: CoinGecko's keyless tier
 * allows about 5 requests a minute, and one read must not spend them all (the native coin's price is another request).
 */
export const KEYLESS_TOKEN_REQUESTS = 3

/** Why a token a keyless call did not ask for has no price; the same text wherever a keyless limit leaves one unpriced. */
export const KEYLESS_LIMIT_REASON = `${PRICE_SOURCE} prices one token per request without a key; ${COINGECKO_KEY_VARIABLE} prices up to ${TOKENS_PER_REQUEST} at once`

const cache = new TtlCache<Price>(PRICE_TTL_MS, PRICE_CACHE_ENTRIES)

/** The client of CoinGecko, which sends the Demo key in its header when `COINGECKO_DEMO_API_KEY` is set. */
export function coinGeckoService(deps: PriceDeps): HttpService {
  return new HttpService(
    { name: PRICE_SOURCE, base: COINGECKO_BASE, key: { variable: COINGECKO_KEY_VARIABLE, header: KEY_HEADER } },
    deps,
  )
}

/** Whether `COINGECKO_DEMO_API_KEY` is set in the environment `deps` read: a keyless call prices only a few tokens. */
export function hasCoinGeckoKey(deps: PriceDeps): boolean {
  return keyFrom(deps.env ?? process.env, COINGECKO_KEY_VARIABLE) !== undefined
}

/** The time `deps` say it is, in milliseconds since the epoch. */
export function nowOf(deps: PriceDeps): number {
  return deps.now?.() ?? Date.now()
}

const NOT_A_PRICE_REASON = `${PRICE_SOURCE} answered something that is not a price.`

function notAPrice(): ToolError {
  return new ToolError("upstream_error", `${PRICE_SOURCE} answered something that is not a list of prices.`)
}

/** The price one reply entry says: absent or without USD is "unpriced"; an entry that is no price at all is not read. */
function priceOf(entry: unknown): Price {
  if (entry === undefined || entry === null) return UNPRICED
  if (!isPlainObject(entry)) return notReadPrice(NOT_A_PRICE_REASON)
  const { usd, usd_24h_change: change, usd_market_cap: cap, last_updated_at: updated } = entry
  if (usd === undefined || usd === null) return UNPRICED
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return notReadPrice(NOT_A_PRICE_REASON)
  return {
    status: "priced",
    usd: priceText(usd),
    change_24h_pct: typeof change === "number" && Number.isFinite(change) ? percentOf(change) : null,
    market_cap_usd: typeof cap === "number" && Number.isFinite(cap) && cap > 0 ? totalText(cap) : null,
    as_of: isoSeconds(updated),
    liquidity_usd: null,
    source: PRICE_SOURCE,
  }
}

/** The reason a failed lookup gives; a cancellation and anything that is no `ToolError` is thrown on. */
export function failureReason(error: unknown): string {
  if (isAbortError(error) || !(error instanceof ToolError)) throw error
  return `${error.code}: ${error.message}`
}

/** Where a lookup keeps its answers and how it reads one reply entry; CoinGecko's by default. */
export type PriceKind = { cache: TtlCache<Price>; priceOf: (entry: unknown) => Price }

/**
 * The price of each of `keys` (each already in the case the reply is matched by), in order. Cached answers are used;
 * the rest are asked in batches of `size`, one after another, at most `limit` of them (the keys of the batches left are
 * `not_read` with `limitReason`). A batch that fails is `not_read` for its keys and is never cached; after a rate limit
 * the batches left are not asked, since they would be refused too.
 */
export async function lookup(
  keys: readonly string[],
  scope: string,
  plan: { size: number; limit: number; limitReason: string },
  ask: (batch: readonly string[]) => Promise<Record<string, unknown>>,
  deps: PriceDeps,
  kind: PriceKind = { cache, priceOf },
): Promise<Price[]> {
  const { size, limit, limitReason } = plan
  const found = new Map<string, Price>()
  const missing: string[] = []
  for (const key of new Set(keys)) {
    const cached = kind.cache.get(`${scope}:${key}`, nowOf(deps))
    if (cached) found.set(key, cached)
    else missing.push(key)
  }
  let refusal: string | undefined
  let asked = 0
  for (let from = 0; from < missing.length; from += size) {
    const batch = missing.slice(from, from + size)
    const unasked = refusal ?? (asked >= limit ? limitReason : undefined)
    if (unasked !== undefined) {
      for (const key of batch) found.set(key, notReadPrice(unasked))
      continue
    }
    asked += 1
    try {
      const body = await ask(batch)
      for (const key of batch) {
        const price = kind.priceOf(Object.hasOwn(body, key) ? body[key] : undefined)
        found.set(key, price)
        if (price.status !== "not_read") kind.cache.set(`${scope}:${key}`, price, nowOf(deps))
      }
    } catch (error) {
      const reason = failureReason(error)
      if (error instanceof ToolError && error.code === "rate_limited") refusal = reason
      for (const key of batch) found.set(key, notReadPrice(reason))
    }
  }
  return keys.map((key) => found.get(key) as Price)
}

async function objectOf(
  service: HttpService,
  path: string,
  query: Record<string, string>,
): Promise<Record<string, unknown>> {
  const body = await service.getJson(path, { query })
  if (!isPlainObject(body)) throw notAPrice()
  return body
}

/**
 * The USD price of each CoinGecko coin id (`ethereum`, `usd-coin`), in order, from `/simple/price` with the market
 * cap, the 24 hour change and the time of the update
 * (https://docs.coingecko.com/reference/simple-price). A failure is `not_read` for the ids it touched, never
 * "unpriced"; an id CoinGecko answers nothing for is `unpriced`. Answers are kept for 60 seconds.
 */
export async function coinPrices(ids: readonly string[], deps: PriceDeps = {}): Promise<Price[]> {
  const service = coinGeckoService(deps)
  return lookup(
    ids,
    "coin",
    { size: COINS_PER_REQUEST, limit: Number.POSITIVE_INFINITY, limitReason: "" },
    (batch) =>
      objectOf(service, "/simple/price", {
        ids: batch.join(","),
        vs_currencies: "usd",
        include_market_cap: "true",
        include_24hr_change: "true",
        include_last_updated_at: "true",
      }),
    deps,
  )
}

/**
 * Whether a platform's contract addresses are told apart by case (Solana's base58 mints are): their case is kept in
 * the request, in the reply's match and in the coin list, else addresses are lowercase, as EVM's are.
 */
export type AddressCase = { caseSensitive?: boolean }

/**
 * The USD price of each contract address on a CoinGecko asset platform, in order, from `/simple/token_price/{platform}`
 * (https://docs.coingecko.com/reference/simple-token-price). Addresses go lowercase in the request and the reply
 * is matched back to them in any case, unless the platform is `caseSensitive`: then they go as given and the reply is
 * matched exactly. At most 100 addresses go in one request; without a key 1, and at most
 * `KEYLESS_TOKEN_REQUESTS` requests, so the addresses beyond the first three not already cached are `not_read` with
 * `KEYLESS_LIMIT_REASON`. A failure is `not_read`, never "unpriced". Answers are kept for 60 seconds.
 */
export async function tokenPrices(
  platform: string,
  addresses: readonly string[],
  deps: PriceDeps = {},
  { caseSensitive = false }: AddressCase = {},
): Promise<Price[]> {
  const service = coinGeckoService(deps)
  const keyed = hasCoinGeckoKey(deps)
  const keys = caseSensitive ? addresses : addresses.map((address) => address.toLowerCase())
  return lookup(
    keys,
    caseSensitive ? `token:${platform}:exact` : `token:${platform}`,
    keyed
      ? { size: TOKENS_PER_REQUEST, limit: Number.POSITIVE_INFINITY, limitReason: "" }
      : { size: TOKENS_PER_REQUEST_KEYLESS, limit: KEYLESS_TOKEN_REQUESTS, limitReason: KEYLESS_LIMIT_REASON },
    async (batch) => {
      const body = await objectOf(service, `/simple/token_price/${encodeURIComponent(platform)}`, {
        contract_addresses: batch.join(","),
        vs_currencies: "usd",
        include_last_updated_at: "true",
        include_market_cap: "true",
        include_24hr_change: "true",
      })
      if (caseSensitive) return body
      return Object.fromEntries(Object.entries(body).map(([address, entry]) => [address.toLowerCase(), entry]))
    },
    deps,
  )
}
