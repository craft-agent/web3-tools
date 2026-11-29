import { ToolError } from "../errors"
import { HttpService } from "../http/client"
import { isPlainObject } from "../rpc/mask"
import { TtlCache } from "./cache"
import { lookup, type PriceDeps } from "./coingecko"
import { percentOf, priceText, totalText } from "./format"
import { JUPITER_SOURCE, notReadPrice, UNPRICED_BY_JUPITER, type Price } from "./schema"

/** Jupiter's Price API v3, which answers without a key: https://developers.jup.ag/docs/price */
const JUPITER_BASE = "https://api.jup.ag"

const PRICE_PATH = "/price/v3"

/** A price is kept this long, as CoinGecko's are. */
const PRICE_TTL_MS = 60_000

const PRICE_CACHE_ENTRIES = 2_000

/** The most mints one `/price/v3` request names (https://developers.jup.ag/docs/price#limitations). */
const MINTS_PER_REQUEST = 50

/**
 * The most `/price/v3` requests one `jupiterPrices` call makes: Jupiter's keyless rate is 0.5 requests a second, so one
 * call is one request and the next call, a read later, is within it.
 */
export const KEYLESS_JUPITER_REQUESTS = 1

/** Why a mint a call did not ask Jupiter for has no price; the same text wherever the limit leaves one unpriced. */
export const JUPITER_LIMIT_REASON = `${JUPITER_SOURCE} prices up to ${MINTS_PER_REQUEST} tokens per request and a keyless call makes ${KEYLESS_JUPITER_REQUESTS} request (its keyless rate is 0.5 requests a second)`

const NOT_A_PRICE_REASON = `${JUPITER_SOURCE} answered something that is not a price.`

const cache = new TtlCache<Price>(PRICE_TTL_MS, PRICE_CACHE_ENTRIES)

function isNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

/**
 * The price one reply entry says: a mint Jupiter left out is "unpriced"; an entry with no price is not read. The
 * 24 hour change is a percentage (https://developers.jup.ag/docs/price#price-response), and the time is `null`: the
 * reply names the block it was computed at, not a time, and its `createdAt` is the token's.
 */
function priceOf(entry: unknown): Price {
  if (entry === undefined || entry === null) return UNPRICED_BY_JUPITER
  if (!isPlainObject(entry)) return notReadPrice(NOT_A_PRICE_REASON)
  const { usdPrice, liquidity, priceChange24h: change } = entry
  if (!isNonNegative(usdPrice)) return notReadPrice(NOT_A_PRICE_REASON)
  return {
    status: "priced",
    usd: priceText(usdPrice),
    change_24h_pct: typeof change === "number" && Number.isFinite(change) ? percentOf(change) : null,
    market_cap_usd: null,
    as_of: null,
    liquidity_usd: isNonNegative(liquidity) ? totalText(liquidity) : null,
    source: JUPITER_SOURCE,
  }
}

/**
 * The USD price of each Solana mint (case-sensitive base58), in order, from Jupiter's `/price/v3`
 * (https://developers.jup.ag/docs/price), with the liquidity behind the price and the 24 hour change. At most 50 mints
 * go in a request and a call makes at most `KEYLESS_JUPITER_REQUESTS` of them, so the mints beyond the first 50 not
 * already cached are `not_read` with `JUPITER_LIMIT_REASON`. A mint Jupiter leaves out is `unpriced`; a failure is
 * `not_read`, never "unpriced". Answers are kept for 60 seconds.
 */
export async function jupiterPrices(mints: readonly string[], deps: PriceDeps = {}): Promise<Price[]> {
  const service = new HttpService({ name: JUPITER_SOURCE, base: JUPITER_BASE }, deps)
  return lookup(
    mints,
    "jupiter",
    { size: MINTS_PER_REQUEST, limit: KEYLESS_JUPITER_REQUESTS, limitReason: JUPITER_LIMIT_REASON },
    async (batch) => {
      const body = await service.getJson(PRICE_PATH, { query: { ids: batch.join(",") } })
      if (!isPlainObject(body)) {
        throw new ToolError("upstream_error", `${JUPITER_SOURCE} answered something that is not a list of prices.`)
      }
      return body
    },
    deps,
    { cache, priceOf },
  )
}
