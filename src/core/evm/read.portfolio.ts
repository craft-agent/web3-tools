import type { z } from "zod"
import { evmChain } from "../chains/evm"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { resolveBlock, type BlockArg } from "./block"
import { readHoldings } from "./read.portfolio.holdings"
import type { portfolioSchema } from "./read.portfolio.schema"
import { findCandidates } from "./read.portfolio.source"
import { valueHoldings } from "./read.portfolio.value"
import { boundedCount, required, resolveSubject } from "./read.subject"
import { LATEST_BLOCK } from "./reads"

/** What `portfolio` takes: the chain, an address or an ENS name, the block, and how many blocks of logs to scan without an index. */
export type PortfolioArgs = { chain?: string; address?: string; block?: BlockArg; blocks?: number }

type PortfolioResult = z.output<typeof portfolioSchema>

const DEFAULT_BLOCKS = 50_000
const MAX_BLOCKS = 1_000_000

/** The most tokens a portfolio lists. */
const MAX_LISTED = 50

/**
 * What an address holds at one block: its native balance and its ERC-20 tokens with their CoinGecko prices and the
 * value of what is priced. The token contracts come from Alchemy's index when `ALCHEMY_API_KEY` serves the chain,
 * else from the ERC-20 `Transfer` logs to the address over the last `blocks` blocks (default 50 000, at most
 * 1 000 000; a scan makes at most 24 requests and names the blocks it did not read). Every balance is read at the
 * one block the result names; zero balances are dropped and counted, and unpriced tokens are marked and counted.
 * NFTs are not read, and a failed index, scan or price is named in `not_read`.
 */
export async function readPortfolio(args: PortfolioArgs, ctx: ToolContext, deps: RpcDeps): Promise<PortfolioResult> {
  const chain = evmChain(required(args.chain, "chain", "portfolio"))
  const blocks = boundedCount(args.blocks, DEFAULT_BLOCKS, MAX_BLOCKS, "blocks", "portfolio")
  const options = { ...deps, signal: ctx.signal }
  const { address, ens } = await resolveSubject(required(args.address, "address", "portfolio"), chain, options)
  const client = evmClient(chain, options)
  const block = await resolveBlock(client, args.block ?? LATEST_BLOCK)
  const found = await findCandidates(client, chain, address, block, blocks)
  const held = await readHoldings(client, chain, address, found.contracts, block)
  const value = await valueHoldings(chain, held.native, held.tokens, options)
  const unanswered =
    held.unanswered === 0 ? [] : [`${held.unanswered} contracts did not answer balanceOf and are not listed`]
  return {
    chain: chain.key,
    address,
    ens,
    block: { number: String(block.number), hash: block.hash },
    source: found.source,
    coverage: found.coverage,
    native: { symbol: chain.native.symbol, ...value.native },
    tokens: value.tokens.slice(0, MAX_LISTED),
    tokens_omitted: Math.max(0, value.tokens.length - MAX_LISTED),
    tokens_more: found.more,
    zero_balances: held.zero,
    unpriced: value.unpriced,
    total_usd: value.totalUsd,
    not_read: ["nfts", ...found.notRead, ...unanswered, ...value.notRead],
  }
}
