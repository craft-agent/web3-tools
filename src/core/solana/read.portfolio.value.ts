import type { z } from "zod"
import { formatAmount } from "../amount"
import type { SolanaChain } from "../chains/solana"
import type { PriceDeps } from "../prices/coingecko"
import { centsText, usdCents } from "../prices/format"
import { failureNotes } from "../prices/notes"
import { TESTNET_PRICE, type Price } from "../prices/schema"
import { solanaCoinPrice, solanaTokenPrices } from "../prices/solana"
import type { Fungible } from "./read.portfolio.holdings"
import type { amountSchema } from "./read.schemas.shared"

/** What one holding is worth: its amount, its price and, where the price is known, its value. */
export type Valued = {
  amount: z.output<typeof amountSchema>
  price: Price
  value_usd: string | null
}

/** A token holding with its value, as the result lists it. */
export type TokenLine = Valued & Pick<Fungible, "mint" | "label" | "decimals" | "accounts">

/** The holdings priced: SOL, every token sorted by value, and what the prices left out. */
export type Valuation = {
  native: Valued
  tokens: TokenLine[]
  /** Tokens whose sources answered without a price. */
  unpriced: number
  /** The sum of the priced holdings' values; `null` on a devnet, which has none. */
  totalUsd: string | null
  /** What the pricing did not read. */
  notRead: string[]
}

type Worth = { line: Valued; cents: bigint | null }

function worth(raw: bigint, decimals: number, price: Price): Worth {
  const cents = price.status === "priced" ? usdCents(raw, decimals, price.usd) : null
  return {
    line: {
      amount: { raw: String(raw), formatted: formatAmount(raw, decimals) },
      price,
      value_usd: cents === null ? null : centsText(cents),
    },
    cents,
  }
}

/** Largest value first, then those without a value, each group by mint. */
function byValue(a: { cents: bigint | null; mint: string }, b: { cents: bigint | null; mint: string }): number {
  if (a.cents !== null && b.cents !== null && a.cents !== b.cents) return a.cents > b.cents ? -1 : 1
  if ((a.cents === null) !== (b.cents === null)) return a.cents === null ? 1 : -1
  if (a.mint === b.mint) return 0
  return a.mint < b.mint ? -1 : 1
}

/**
 * Prices SOL and the tokens, once for all of them (CoinGecko, and Jupiter for what CoinGecko does not price; none on a
 * devnet), and values each at its price. Tokens are sorted by value, largest first, then those without a value by
 * mint; the total sums what has a value, every token included, and says nothing of what has none, which is counted
 * (`unpriced`) or named in `notRead`.
 */
export async function valueHoldings(
  chain: SolanaChain,
  lamports: bigint,
  fungible: readonly Fungible[],
  deps: PriceDeps,
): Promise<Valuation> {
  const mints = fungible.map(({ mint }) => mint)
  const [nativeQuote, quotes]: [Price, Price[]] = chain.testnet
    ? [TESTNET_PRICE, mints.map(() => TESTNET_PRICE)]
    : await Promise.all([solanaCoinPrice(deps), solanaTokenPrices(mints, deps)])
  const nativeWorth = worth(lamports, chain.native.decimals, nativeQuote)
  const tokens = fungible
    .map((holding, index) => {
      const { line, cents } = worth(holding.raw, holding.decimals, quotes[index] as Price)
      const { mint, label, decimals, accounts } = holding
      return { cents, mint, line: { mint, label, decimals, accounts, ...line } }
    })
    .sort(byValue)
  const total = tokens.reduce((sum, { cents }) => sum + (cents ?? 0n), nativeWorth.cents ?? 0n)
  return {
    native: nativeWorth.line,
    tokens: tokens.map(({ line }) => line),
    unpriced: quotes.filter((price) => price.status === "unpriced").length,
    totalUsd: chain.testnet ? null : centsText(total),
    notRead: failureNotes(quotes, nativeQuote),
  }
}
