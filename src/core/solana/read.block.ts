import { solanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { isoTime } from "../evm/read.format"
import { solanaClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { PROGRAM_NAMES } from "./decode.known"
import { fetchBlock, latestSlot } from "./read.block.fetch"
import type { BlockResult } from "./read.block.schema"
import { blockStats } from "./read.block.stats"
import { solText } from "./read.format"
import { blockUrl } from "./send.lookup"

/** What `block` takes: the cluster's key and the slot (the latest confirmed one by default), both optional until the method needs them. */
export type BlockArgs = { chain?: string; slot?: number }

/** The reward a leader gets for the fees of its block. */
const FEE_REWARD = "Fee"

/**
 * One block with its transactions: its header's figures, its transactions by kind (vote, non-vote, failed), what they
 * paid (the signature fee and the rest), the compute units they used and the programs most called, from a single
 * `getBlock` at `confirmed`. `slot` defaults to the latest confirmed slot (`getSlot`). A slot that was skipped, is
 * missing or is not available is `not_found`; one the node's ledger has cleaned up is `upstream_error` with
 * `details.reason` `no_history`; a block over the byte cap is `upstream_error` too.
 */
export async function readBlock(args: BlockArgs, ctx: ToolContext, deps: RpcDeps): Promise<BlockResult> {
  if (args.chain === undefined) throw new ToolError("invalid_argument", 'Method "block" needs `chain`.')
  const chain = solanaChain(args.chain)
  const client = solanaClient(chain, { ...deps, signal: ctx.signal })
  const slot = args.slot ?? (await latestSlot(client))
  const block = await fetchBlock(client, slot)
  const stats = blockStats(block.transactions)
  const reward = block.rewards?.find(({ rewardType }) => rewardType === FEE_REWARD)
  const { fees } = stats
  return {
    chain: chain.key,
    slot: String(slot),
    blockhash: block.blockhash,
    parent_slot: String(block.parentSlot),
    previous_blockhash: block.previousBlockhash,
    block_height: block.blockHeight == null ? null : String(block.blockHeight),
    time: block.blockTime == null ? null : isoTime(block.blockTime),
    timestamp: block.blockTime ?? null,
    leader: reward?.pubkey ?? null,
    leader_reward: reward === undefined ? null : solText(chain, BigInt(reward.lamports)),
    transactions: { total: stats.total, vote: stats.vote, non_vote: stats.nonVote, failed: stats.failed },
    fees: {
      total: solText(chain, fees.total),
      base: solText(chain, fees.base),
      priority: solText(chain, fees.priority),
    },
    compute_units: stats.computeUnits,
    programs_called: stats.programs.map(({ address, calls }) => ({
      address,
      name: PROGRAM_NAMES[address] ?? null,
      calls,
    })),
    explorer: blockUrl(chain, BigInt(slot)),
  }
}
