import { z } from "zod"
import { EVM_CHAINS } from "../chains/evm"
import { SOLANA_CHAINS } from "../chains/solana"
import { ToolError } from "../errors"
import { isEvmAddress, parseEvmAddress } from "../evm/address"
import { parseSolanaAddress } from "../solana/address"
import type { PriceDeps } from "./coingecko"
import { searchCoins } from "./coingecko.search"
import { priceSchema } from "./schema"

/** What a search's result says of the candidates. */
export const CANDIDATES_NOTE = "candidates share the symbol; none is chosen"

/** A query is a symbol or a name; one longer than this is not one. */
const MAX_QUERY_CHARS = 100

const candidateSchema = z.object({
  id: z.string().describe("CoinGecko's id for the coin."),
  name: z.string().describe("The coin's name as CoinGecko gives it (data)."),
  symbol: z.string().describe("The coin's symbol as CoinGecko gives it (data)."),
  market_cap_rank: z.number().nullable().describe("CoinGecko's market cap rank; null when it has none."),
  price: priceSchema,
  addresses: z
    .array(
      z.object({
        chain: z.string().describe("A chain's key."),
        address: z
          .string()
          .describe(
            "The coin's contract there, as the chain spells an address: checksum case on an EVM chain, base58 on Solana.",
          ),
      }),
    )
    .describe("The coin's contracts on the chains of this package's table only, EVM chains first, then Solana."),
})

/** The result of a search by symbol or name: the candidates found, with none chosen. */
export const searchResultSchema = z.object({
  query: z.string().describe("The symbol or name searched."),
  candidates: z
    .array(candidateSchema)
    .describe("At most 5 coins, those whose symbol is the query first, then by market cap rank."),
  candidates_omitted: z.number().int().describe("Coins the search found beyond those listed."),
  note: z.literal(CANDIDATES_NOTE),
  not_read: z
    .array(z.string())
    .describe("What the search could not read, such as the contracts of the candidates; never read as none."),
})

/** What a search by symbol or name found. */
export type SearchResult = z.output<typeof searchResultSchema>

/** The checksummed EVM address `text` is, or `null` when it is not an address. */
function evmAddressOrNull(text: string): string | null {
  if (!isEvmAddress(text)) return null
  try {
    return parseEvmAddress(text.toLowerCase())
  } catch {
    return null
  }
}

/** A Solana address as `text` says it, or `null` when it is not one. */
function solanaAddressOrNull(text: string): string | null {
  try {
    return parseSolanaAddress(text, "address")
  } catch {
    return null
  }
}

/** Every chain of the table that CoinGecko has a platform for, with how the chain spells an address. */
const CONTRACT_CHAINS: readonly { key: string; platform: string; addressOf: (text: string) => string | null }[] = [
  ...EVM_CHAINS.flatMap((chain) =>
    "coingecko" in chain ? [{ key: chain.key, platform: chain.coingecko.platform, addressOf: evmAddressOrNull }] : [],
  ),
  ...SOLANA_CHAINS.flatMap((chain) =>
    "coingecko" in chain
      ? [{ key: chain.key, platform: chain.coingecko.platform, addressOf: solanaAddressOrNull }]
      : [],
  ),
]

/** The contract `platforms` (CoinGecko's platform id to address) give on each chain of the table, EVM chains first then Solana, as the chain spells it. */
function contractsOf(platforms: Readonly<Record<string, string>>): { chain: string; address: string }[] {
  return CONTRACT_CHAINS.flatMap(({ key, platform, addressOf }) => {
    const address = addressOf(platforms[platform] ?? "")
    return address === null ? [] : [{ chain: key, address }]
  })
}

/**
 * The candidates CoinGecko finds for `query` (a symbol or a name of 1 to 100 characters, else `invalid_argument`), at
 * most 5, each with its price and its contract on every chain of the table, EVM and Solana alike; none is chosen. See
 * {@link searchCoins}.
 */
export async function priceSearch(query: string, deps: PriceDeps): Promise<SearchResult> {
  const text = query.trim()
  if (text === "" || text.length > MAX_QUERY_CHARS) {
    throw new ToolError(
      "invalid_argument",
      `Method "price" takes \`query\` as a symbol or a name of 1 to ${MAX_QUERY_CHARS} characters.`,
    )
  }
  const found = await searchCoins(text, deps)
  return {
    query: text,
    candidates: found.candidates.map(({ id, name, symbol, market_cap_rank, platforms, price }) => ({
      id,
      name,
      symbol,
      market_cap_rank,
      price,
      addresses: contractsOf(platforms),
    })),
    candidates_omitted: found.omitted,
    note: CANDIDATES_NOTE,
    not_read: found.platformsNotRead === null ? [] : [`contracts of the candidates: ${found.platformsNotRead}`],
  }
}
