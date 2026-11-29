import { solanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { TESTNET_PRICE, type Price } from "../prices/schema"
import { priceSearch } from "../prices/search"
import { solanaCoinPrice, solanaTokenPrices } from "../prices/solana"
import { solanaClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { parseSolanaAddress } from "./address"
import type { PriceResult } from "./read.price.schema"
import { readMint } from "./read.mint"
import { SlotRead } from "./slot"

/** What `price` takes: a chain with an optional token (a mint), or a query; never both. */
export type PriceArgs = { chain?: string; token?: string; query?: string }

const BAD_COMBINATION = 'Method "price" takes `query` alone, or `chain` with an optional `token`.'

/**
 * The price of SOL or of a token as CoinGecko, or Jupiter for a token CoinGecko does not price, estimates it, with its
 * source and time. `chain` alone prices SOL; with `token` (a mint) that token, whose decimals and name are read from the
 * mint and its metadata account at one slot. A devnet has no price. `query` alone searches CoinGecko for a symbol or a
 * name and lists the candidates (at most 5) with their price and their contracts on the chains of the table, EVM and
 * Solana, and chooses none. A lookup that failed is `not_read`, never "unpriced".
 */
export async function readPrice(args: PriceArgs, ctx: ToolContext, deps: RpcDeps): Promise<PriceResult> {
  const priceDeps = { ...deps, signal: ctx.signal }
  if (args.query !== undefined) {
    if (args.chain !== undefined || args.token !== undefined) throw new ToolError("invalid_argument", BAD_COMBINATION)
    return priceSearch(args.query, priceDeps)
  }
  if (args.chain === undefined) throw new ToolError("invalid_argument", BAD_COMBINATION)
  const chain = solanaChain(args.chain)
  if (args.token === undefined) {
    return { chain: chain.key, token: null, price: chain.testnet ? TESTNET_PRICE : await solanaCoinPrice(priceDeps) }
  }
  const mint = parseSolanaAddress(args.token, "token")
  const view = await readMint(solanaClient(chain, priceDeps), new SlotRead({ signal: ctx.signal }), mint)
  const [price] = chain.testnet ? [TESTNET_PRICE] : await solanaTokenPrices([mint], priceDeps)
  return {
    chain: chain.key,
    token: { mint, name: view.label.name, symbol: view.label.symbol, decimals: view.facts.decimals },
    price: price as Price,
  }
}
