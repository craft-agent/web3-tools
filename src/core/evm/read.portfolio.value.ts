import type { z } from "zod"
import { formatAmount } from "../amount"
import type { EvmChain } from "../chains/evm"
import { centsText, usdCents } from "../prices/format"
import type { Price } from "../prices/schema"
import type { PriceDeps } from "../prices/coingecko"
import type { Holding } from "./read.portfolio.holdings"
import { pricingOrder } from "./read.portfolio.order"
import { contractPrices, nativePrice } from "./read.price"
import type { amountSchema } from "./read.schemas.shared"

/** What one holding is worth: its amount, its price and, where both are known, its value. */
export type Valued = {
  amount: z.output<typeof amountSchema>
  price: Price
  value_usd: string | null
}

/** A token holding with its value, as the result lists it. */
export type TokenLine = Valued & { address: string; symbol: string | null; decimals: number | null }

/** The holdings priced: the native coin, every token sorted by value, and what the prices left out. */
export type Valuation = {
  native: Valued
  tokens: TokenLine[]
  /** Tokens CoinGecko answered without a price for. */
  unpriced: number
  /** The sum of the priced holdings' values; `null` on a testnet, which has none. */
  totalUsd: string | null
  /** What the pricing did not read. */
  notRead: string[]
}

type Worth = { line: Valued; cents: bigint | null }

function worth(raw: bigint, decimals: number | null, price: Price): Worth {
  const cents = price.status === "priced" && decimals !== null ? usdCents(raw, decimals, price.usd) : null
  const formatted = decimals === null ? null : formatAmount(raw, decimals)
  return {
    line: { amount: { raw: String(raw), formatted }, price, value_usd: cents === null ? null : centsText(cents) },
    cents,
  }
}

function byValue(a: { cents: bigint | null; address: string }, b: { cents: bigint | null; address: string }): number {
  if (a.cents !== null && b.cents !== null && a.cents !== b.cents) return a.cents > b.cents ? -1 : 1
  if ((a.cents === null) !== (b.cents === null)) return a.cents === null ? 1 : -1
  return a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1
}

function failureNotes(prices: readonly Price[], native: Price): string[] {
  const counts = new Map<string, number>()
  for (const price of prices)
    if (price.status === "not_read") counts.set(price.reason, (counts.get(price.reason) ?? 0) + 1)
  return [
    ...(native.status === "not_read" ? [`native price: ${native.reason}`] : []),
    ...[...counts].map(([reason, count]) => `prices of ${count} tokens: ${reason}`),
  ]
}

/**
 * Prices the native balance and the tokens (CoinGecko, none on a testnet) and values each at its price. Tokens are
 * sorted by value, largest first, then those without a value by address; the total sums what has a value, and says
 * nothing of what has none, which is counted (`unpriced`) or named in `notRead`. Tokens are asked for in the order
 * `pricingOrder` gives, so that without a CoinGecko key, which prices only a few tokens a call, those CoinGecko lists
 * and the largest balances are the ones priced.
 */
export async function valueHoldings(
  chain: EvmChain,
  native: bigint,
  held: readonly Holding[],
  deps: PriceDeps,
): Promise<Valuation> {
  const { ordered: holdings, notRead: orderNotRead } = await pricingOrder(chain, held, deps)
  const [nativeQuote, quotes] = await Promise.all([
    nativePrice(chain, deps),
    contractPrices(
      chain,
      holdings.map(({ address }) => address),
      deps,
    ),
  ])
  const nativeWorth = worth(native, chain.native.decimals, nativeQuote)
  const tokens = holdings
    .map((holding, index) => ({ holding, ...worth(holding.raw, holding.decimals, quotes[index] as Price) }))
    .map(({ holding, line, cents }) => ({
      cents,
      address: holding.address,
      token: { address: holding.address, symbol: holding.symbol, decimals: holding.decimals, ...line },
    }))
    .sort(byValue)
  const total = tokens.reduce((sum, { cents }) => sum + (cents ?? 0n), nativeWorth.cents ?? 0n)
  const withoutDecimals = holdings.filter(
    (holding, index) => quotes[index]?.status === "priced" && holding.decimals === null,
  ).length
  return {
    native: nativeWorth.line,
    tokens: tokens.map(({ token }) => token),
    unpriced: quotes.filter((price) => price.status === "unpriced").length,
    totalUsd: chain.testnet ? null : centsText(total),
    notRead: [
      ...orderNotRead,
      ...failureNotes(quotes, nativeQuote),
      ...(withoutDecimals > 0
        ? [`${withoutDecimals} priced tokens declare no decimals, so their value is not computed`]
        : []),
    ],
  }
}
