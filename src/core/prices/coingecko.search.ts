import { ToolError } from "../errors"
import { isPlainObject } from "../rpc/mask"
import { TtlCache } from "./cache"
import { coinGeckoService, coinPrices, failureReason, nowOf, type AddressCase, type PriceDeps } from "./coingecko"
import type { Price } from "./schema"

/** The coins a search names that are priced and have their platforms looked up. */
const MAX_CANDIDATES = 5

/** CoinGecko's list of coins with their contract addresses changes slowly and weighs several MiB: it is kept an hour. */
const COIN_LIST_TTL_MS = 60 * 60 * 1000

const COIN_LIST_ENTRIES = 1

const LIST_ENTRY = "coins"

/**
 * What `/coins/list?include_platform=true` says: a coin id's contract address on each CoinGecko asset platform, and
 * the contract addresses CoinGecko lists on each platform, as it writes them, and the same lowercased for the platforms
 * asked for that way (filled on demand).
 */
type CoinList = {
  platforms: ReadonlyMap<string, Readonly<Record<string, string>>>
  listed: ReadonlyMap<string, ReadonlySet<string>>
  lowercased: Map<string, ReadonlySet<string>>
}

const listCache = new TtlCache<CoinList>(COIN_LIST_TTL_MS, COIN_LIST_ENTRIES)

/** One coin a search found, with the platforms it has a contract on and its price. */
export type CoinCandidate = {
  id: string
  name: string
  symbol: string
  market_cap_rank: number | null
  /** Platform id to contract address, as CoinGecko writes it (lowercase). */
  platforms: Record<string, string>
  price: Price
}

/** What a search came to: the candidates by rank, how many more it found, and why their platforms could not be read. */
export type CoinSearch = {
  candidates: CoinCandidate[]
  omitted: number
  /** Why the platforms of the candidates were not read; `null` when they were. */
  platformsNotRead: string | null
}

type Found = { id: string; name: string; symbol: string; rank: number | null }

function notAnswer(what: string): ToolError {
  return new ToolError("upstream_error", `CoinGecko answered something that is not ${what}.`)
}

function foundOf(item: unknown): Found[] {
  if (!isPlainObject(item) || typeof item.id !== "string" || typeof item.symbol !== "string") return []
  const rank =
    typeof item.market_cap_rank === "number" && Number.isFinite(item.market_cap_rank) ? item.market_cap_rank : null
  return [{ id: item.id, name: typeof item.name === "string" ? item.name : item.id, symbol: item.symbol, rank }]
}

/** The coins `/search` found for `query`, as CoinGecko lists them. */
async function search(query: string, deps: PriceDeps): Promise<Found[]> {
  const body = await coinGeckoService(deps).getJson("/search", { query: { query } })
  if (!isPlainObject(body) || !Array.isArray(body.coins)) throw notAnswer("a search result")
  return body.coins.flatMap(foundOf)
}

/** The coins whose symbol is `query` first, then by market cap rank (the best first, unranked last). */
function ranked(found: readonly Found[], query: string): Found[] {
  const wanted = query.trim().toLowerCase()
  const exact = (coin: Found) => (coin.symbol.toLowerCase() === wanted ? 0 : 1)
  const rank = (coin: Found) => coin.rank ?? Number.POSITIVE_INFINITY
  return found
    .map((coin, order) => ({ coin, order }))
    .sort((a, b) => exact(a.coin) - exact(b.coin) || rank(a.coin) - rank(b.coin) || a.order - b.order)
    .map(({ coin }) => coin)
}

function platformsOf(entry: unknown): Record<string, string> {
  if (!isPlainObject(entry)) return {}
  return Object.fromEntries(
    Object.entries(entry).filter((pair): pair is [string, string] => typeof pair[1] === "string" && pair[1] !== ""),
  )
}

/** Every coin's platforms from `/coins/list?include_platform=true`, kept for an hour. */
async function coinList(deps: PriceDeps): Promise<CoinList> {
  const now = nowOf(deps)
  const cached = listCache.get(LIST_ENTRY, now)
  if (cached) return cached
  const body = await coinGeckoService(deps).getJson("/coins/list", { query: { include_platform: "true" } })
  if (!Array.isArray(body)) throw notAnswer("a list of coins")
  const platforms = new Map<string, Record<string, string>>()
  const listed = new Map<string, Set<string>>()
  for (const entry of body) {
    if (!isPlainObject(entry) || typeof entry.id !== "string") continue
    const held = platformsOf(entry.platforms)
    platforms.set(entry.id, held)
    for (const [platform, address] of Object.entries(held)) {
      listed.set(platform, (listed.get(platform) ?? new Set<string>()).add(address))
    }
  }
  const list = { platforms, listed, lowercased: new Map<string, ReadonlySet<string>>() }
  listCache.set(LIST_ENTRY, list, now)
  return list
}

/**
 * The contract addresses CoinGecko lists on `platform` (lowercase, or as CoinGecko writes them when the platform is
 * `caseSensitive`), from the same `/coins/list?include_platform=true` a search reads, kept for an hour. A list that
 * cannot be read throws a `ToolError` naming CoinGecko.
 */
export async function listedAddresses(
  platform: string,
  deps: PriceDeps = {},
  { caseSensitive = false }: AddressCase = {},
): Promise<ReadonlySet<string>> {
  const list = await coinList(deps)
  const listed = list.listed.get(platform) ?? new Set<string>()
  if (caseSensitive) return listed
  const kept = list.lowercased.get(platform)
  if (kept) return kept
  const lowercased = new Set([...listed].map((address) => address.toLowerCase()))
  list.lowercased.set(platform, lowercased)
  return lowercased
}

/**
 * The coins CoinGecko finds for `query` (a symbol or a name, from `/search`): at most 5, those whose symbol is exactly
 * the query first, then by market cap rank, each with its price and the contract address it has on each platform
 * (`/coins/list?include_platform=true`, kept for an hour) and the rest counted in `omitted`. Nothing is chosen: many
 * tokens share a symbol, and the caller decides. A failed search throws; a failed list leaves the platforms empty and
 * says so in `platformsNotRead`, and a price that failed is `not_read` in its candidate. See
 * https://docs.coingecko.com/reference/search-data and https://docs.coingecko.com/reference/coins-list.
 */
export async function searchCoins(query: string, deps: PriceDeps = {}): Promise<CoinSearch> {
  const found = ranked(await search(query, deps), query)
  const top = found.slice(0, MAX_CANDIDATES)
  if (top.length === 0) return { candidates: [], omitted: 0, platformsNotRead: null }
  let platforms: CoinList["platforms"] = new Map()
  let platformsNotRead: string | null = null
  try {
    platforms = (await coinList(deps)).platforms
  } catch (error) {
    platformsNotRead = failureReason(error)
  }
  const prices = await coinPrices(
    top.map((coin) => coin.id),
    deps,
  )
  return {
    candidates: top.map((coin, index) => ({
      id: coin.id,
      name: coin.name,
      symbol: coin.symbol,
      market_cap_rank: coin.rank,
      platforms: { ...platforms.get(coin.id) },
      price: prices[index] as Price,
    })),
    omitted: found.length - top.length,
    platformsNotRead,
  }
}
