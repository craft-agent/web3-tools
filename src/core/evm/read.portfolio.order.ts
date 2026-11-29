import type { EvmChain } from "../chains/evm"
import { failureReason, hasCoinGeckoKey, type PriceDeps } from "../prices/coingecko"
import { listedAddresses } from "../prices/coingecko.search"
import type { Holding } from "./read.portfolio.holdings"

/** What `not_read` names when the coin list that orders the tokens to price could not be read. */
export const COIN_LIST_NOT_READ = "coin_list"

/** The order tokens are priced in, and what was not read to make it. */
export type PricingOrder = { ordered: Holding[]; notRead: string[] }

/** Whether `holding` has a balance in whole tokens, which compares across tokens. */
function hasDecimals(holding: Holding): holding is Holding & { decimals: number } {
  return holding.decimals !== null
}

/**
 * Larger balance first with the decimals applied (`raw / 10^decimals`, compared exactly by scaling both to the larger
 * number of decimals), those without decimals last, then by address.
 */
function byAmount(a: Holding, b: Holding): number {
  if (hasDecimals(a) && hasDecimals(b)) {
    const scale = Math.max(a.decimals, b.decimals)
    const left = a.raw * 10n ** BigInt(scale - a.decimals)
    const right = b.raw * 10n ** BigInt(scale - b.decimals)
    if (left !== right) return left > right ? -1 : 1
  } else if (hasDecimals(a) !== hasDecimals(b)) {
    return hasDecimals(a) ? -1 : 1
  }
  return a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1
}

/**
 * The order to ask for the prices of `held` in. With a CoinGecko key every token is priced in one request and the
 * order only ranks them by balance. Without one, a call prices only a few tokens, so those CoinGecko lists on the
 * chain's platform (from its coin list, which is cached) come first and the rest after, each group by balance. A coin
 * list that cannot be read leaves the balance order and is named in `notRead`.
 */
export async function pricingOrder(chain: EvmChain, held: readonly Holding[], deps: PriceDeps): Promise<PricingOrder> {
  const byBalance = [...held].sort(byAmount)
  if (chain.coingecko === undefined || chain.testnet || hasCoinGeckoKey(deps) || held.length === 0) {
    return { ordered: byBalance, notRead: [] }
  }
  try {
    const listed = await listedAddresses(chain.coingecko.platform, deps)
    const isListed = (holding: Holding) => listed.has(holding.address.toLowerCase())
    return {
      ordered: [...byBalance.filter(isListed), ...byBalance.filter((holding) => !isListed(holding))],
      notRead: [],
    }
  } catch (error) {
    return { ordered: byBalance, notRead: [`${COIN_LIST_NOT_READ}: ${failureReason(error)}`] }
  }
}
