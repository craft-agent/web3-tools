import type { z } from "zod"
import { evmChain, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { coinPrices, tokenPrices, type PriceDeps } from "../prices/coingecko"
import { notReadPrice, TESTNET_PRICE, type Price } from "../prices/schema"
import { priceSearch } from "../prices/search"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { parseEvmAddress } from "./address"
import type { priceResultSchema } from "./read.price.schema"
import { readTokenLabels } from "./read.token.facts"
import { LATEST_BLOCK } from "./reads"
import { required } from "./read.subject"

/** What `price` takes: a chain with an optional token, or a query; never both. */
export type PriceArgs = { chain?: string; token?: string; query?: string }

type PriceResult = z.output<typeof priceResultSchema>

/** The price of the native coin of `chain`, or why there is none. */
export async function nativePrice(chain: EvmChain, deps: PriceDeps): Promise<Price> {
  if (chain.testnet) return TESTNET_PRICE
  if (chain.coingecko === undefined)
    return notReadPrice(`CoinGecko has no coin for ${chain.name} in this package's table.`)
  return (await coinPrices([chain.coingecko.coin], deps))[0] as Price
}

/** The price of each token at `addresses` on `chain`, in order, or why there is none. */
export async function contractPrices(chain: EvmChain, addresses: readonly string[], deps: PriceDeps): Promise<Price[]> {
  if (chain.testnet) return addresses.map(() => TESTNET_PRICE)
  if (chain.coingecko === undefined) {
    return addresses.map(() => notReadPrice(`CoinGecko has no platform for ${chain.name} in this package's table.`))
  }
  return tokenPrices(chain.coingecko.platform, addresses, deps)
}

/** The price of the token at `address` on `chain`, or why there is none. */
export async function contractPrice(chain: EvmChain, address: string, deps: PriceDeps): Promise<Price> {
  return (await contractPrices(chain, [address], deps))[0] as Price
}

async function priceByChain(args: PriceArgs, ctx: ToolContext, deps: RpcDeps): Promise<PriceResult> {
  const chain = evmChain(required(args.chain, "chain", "price"))
  if (args.token === undefined) return { chain: chain.key, token: null, price: await nativePrice(chain, deps) }
  const address = parseEvmAddress(args.token)
  const client = evmClient(chain, { ...deps, signal: ctx.signal })
  const [price, [label]] = await Promise.all([
    contractPrice(chain, address, { ...deps, signal: ctx.signal }),
    readTokenLabels(client, chain, [address], LATEST_BLOCK),
  ])
  return { chain: chain.key, token: { address, ...label }, price }
}

/**
 * The price of a coin as CoinGecko estimates it, with its source and time. `chain` alone prices the chain's native
 * coin, and with `token` that ERC-20 token (its symbol and decimals read on-chain at the latest block); a testnet has no
 * price. `query` alone searches CoinGecko for a symbol or a name and lists the candidates (at most 5) with their price
 * and their contracts on the chains of the table, Solana's included, and chooses none. A lookup that failed is
 * `not_read`, never "unpriced".
 */
export async function readPrice(args: PriceArgs, ctx: ToolContext, deps: RpcDeps): Promise<PriceResult> {
  if (args.query === undefined) return priceByChain(args, ctx, deps)
  if (args.chain !== undefined || args.token !== undefined) {
    throw new ToolError("invalid_argument", 'Method "price" takes `query` alone, or `chain` with an optional `token`.')
  }
  return priceSearch(args.query, { ...deps, signal: ctx.signal })
}
