import { SOLANA_CHAINS } from "../chains/solana"
import { coinPrices, tokenPrices, type PriceDeps } from "./coingecko"
import { jupiterPrices } from "./jupiter"
import { notReadPrice, type Price } from "./schema"

/** The wrapped SOL mint, which Jupiter prices SOL by. */
export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112"

/** CoinGecko's platform and coin for Solana's mainnet. */
const COINGECKO = SOLANA_CHAINS[0].coingecko

/**
 * What a price comes to when CoinGecko's answer was `first` and Jupiter, asked for what CoinGecko did not price, said
 * `second`. A price wins; a failure is never read as "no price", so unless both sources answered without one, the
 * result is `not_read` with the failures of both, joined.
 */
function afterFallback(first: Price, second: Price): Price {
  if (first.status === "priced") return first
  if (second.status === "priced") return second
  if (first.status === "unpriced" && second.status === "unpriced") return second
  const reasons = [first, second].flatMap((price) => (price.status === "not_read" ? [price.reason] : []))
  return notReadPrice(reasons.join("; "))
}

/**
 * The USD price of each Solana mint, in order: CoinGecko's (case-sensitive, within its keyless limit), and Jupiter's for
 * every mint CoinGecko did not price, whatever the reason (no price, a failure or the keyless limit). Every price names
 * its source, and a Jupiter price carries its liquidity. A mint is `unpriced` only when both answered without a price;
 * one that either failed for is `not_read` with the failures joined.
 */
export async function solanaTokenPrices(mints: readonly string[], deps: PriceDeps = {}): Promise<Price[]> {
  const first = await tokenPrices(COINGECKO.platform, mints, deps, { caseSensitive: true })
  const toAsk = mints.filter((_, index) => first[index]?.status !== "priced")
  if (toAsk.length === 0) return first
  const second = await jupiterPrices(toAsk, deps)
  let next = 0
  return first.map((price) => (price.status === "priced" ? price : afterFallback(price, second[next++] as Price)))
}

/** The USD price of SOL: CoinGecko's, and Jupiter's for wrapped SOL when CoinGecko did not price it. */
export async function solanaCoinPrice(deps: PriceDeps = {}): Promise<Price> {
  const [first] = await coinPrices([COINGECKO.coin], deps)
  if (first?.status === "priced") return first
  const [second] = await jupiterPrices([WRAPPED_SOL_MINT], deps)
  return afterFallback(first as Price, second as Price)
}
