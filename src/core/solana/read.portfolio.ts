import { solanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { solanaClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { parseSolanaAddress } from "./address"
import { readMints } from "./read.mint"
import { classify, MAX_MINTS_READ, readHeld } from "./read.portfolio.holdings"
import { readNfts } from "./read.portfolio.nfts"
import { MAX_NFTS, MAX_TOKENS, type PortfolioResult } from "./read.portfolio.schema"
import { valueHoldings } from "./read.portfolio.value"
import { balanceAt, SlotRead, slotSummary } from "./slot"

/** What `portfolio` takes: the cluster's key and the owner, both optional until the method needs them. */
export type PortfolioArgs = { chain?: string; owner?: string }

/**
 * What `owner` holds on `chain`: its SOL, and its tokens under the Token and Token-2022 programs, summed by mint,
 * with their names and symbols (from at most 200 mints and their Token Metadata accounts), prices (CoinGecko, and
 * Jupiter for what CoinGecko does not price) and values, the largest first. The balance, the token accounts and the
 * mints are read at one slot. NFTs (a mint with 0 decimals and a supply of 1) are listed apart: from Helius's DAS
 * index when `HELIUS_API_KEY` is set (compressed NFTs and Core assets too, at the index's own slot), else from the token
 * accounts. A list is capped and says what it left out.
 */
export async function readPortfolio(args: PortfolioArgs, ctx: ToolContext, deps: RpcDeps): Promise<PortfolioResult> {
  if (args.chain === undefined || args.owner === undefined) {
    throw new ToolError("invalid_argument", 'Method "portfolio" needs `chain` and `owner`.')
  }
  const chain = solanaChain(args.chain)
  const owner = parseSolanaAddress(args.owner, "owner")
  const clientDeps = { ...deps, signal: ctx.signal }
  const client = solanaClient(chain, clientDeps)
  const read = new SlotRead({ signal: ctx.signal })
  const lamports = await balanceAt(client, read, owner)
  const { held, zeroBalances } = await readHeld(client, read, owner)
  const views = await readMints(
    client,
    read,
    held.slice(0, MAX_MINTS_READ).map(({ mint }) => mint),
  )
  const slot = slotSummary(read)
  const { fungible, nfts: nftHeld, notRead: holdingsNotRead } = classify(held, views)
  const valuation = await valueHoldings(chain, lamports, fungible, clientDeps)
  const list = await readNfts(client, owner, nftHeld)
  return {
    chain: chain.key,
    owner,
    slot,
    native: valuation.native,
    tokens: valuation.tokens.slice(0, MAX_TOKENS),
    tokens_omitted: Math.max(valuation.tokens.length - MAX_TOKENS, 0),
    zero_balances: zeroBalances,
    unpriced: valuation.unpriced,
    total_usd: valuation.totalUsd,
    nfts: list.nfts.slice(0, MAX_NFTS),
    nfts_omitted: Math.max(list.nfts.length - MAX_NFTS, 0),
    nfts_more: list.more,
    nfts_source: list.source,
    not_read: [...holdingsNotRead, ...valuation.notRead, ...list.notRead],
  }
}
