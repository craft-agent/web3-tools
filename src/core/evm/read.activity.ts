import type { z } from "zod"
import { evmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { hasIndex, servesInternal, servesTransferTime } from "./read.alchemy"
import { indexActivity } from "./read.activity.alchemy"
import { decodeCursor, encodeCursor } from "./read.activity.cursor"
import { logActivity } from "./read.activity.logs"
import type { activitySchema } from "./read.activity.schema"
import { boundedCount, required, resolveSubject } from "./read.subject"
import { resolveBlock } from "./block"
import { LATEST_BLOCK } from "./reads"

/** What `activity` takes: the chain, an address or an ENS name, how many transfers a page holds, and where the last page ended. */
export type ActivityArgs = { chain?: string; address?: string; limit?: number; cursor?: string }

type ActivityResult = z.output<typeof activitySchema>

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

function wrongSource(source: string): ToolError {
  return new ToolError(
    "invalid_argument",
    `The \`cursor\` came from the ${source}, which this call does not read from; start again without it.`,
  )
}

/**
 * An address's transfers, newest first, a page at a time. With `ALCHEMY_API_KEY` serving the chain they come from
 * Alchemy's transfer index (native, token and, on Ethereum, Polygon, Base, BNB and Avalanche, internal transfers);
 * otherwise from the Transfer logs of the last 50 000 blocks (tokens only, at most 24 requests for each kind of
 * log), whose coverage the result carries. `limit` (default 20, at most 100) caps a page and `next_cursor` is opaque.
 * Zero-value token transfers into the address from others, which address poisoning sends, are left out and counted.
 * What a source does not give is named in `not_read`, never read as nothing.
 */
export async function readActivity(args: ActivityArgs, ctx: ToolContext, deps: RpcDeps): Promise<ActivityResult> {
  const chain = evmChain(required(args.chain, "chain", "activity"))
  const limit = boundedCount(args.limit, DEFAULT_LIMIT, MAX_LIMIT, "limit", "activity")
  const cursor = args.cursor === undefined ? undefined : decodeCursor(args.cursor)
  const options = { ...deps, signal: ctx.signal }
  const { address, ens } = await resolveSubject(required(args.address, "address", "activity"), chain, options)
  const client = evmClient(chain, options)
  const base = { chain: chain.key, address, ens }
  if (hasIndex(client)) {
    if (cursor?.s === "logs") throw wrongSource("transfer logs")
    const page = await indexActivity(client, chain, address, limit, cursor)
    return {
      ...base,
      source: "alchemy_index",
      items: page.items,
      items_omitted: 0,
      next_cursor: page.cursor === null ? null : encodeCursor(page.cursor),
      coverage: null,
      zero_value_dropped: page.poisoning,
      not_read: [
        ...(servesInternal(chain.key) ? [] : ["internal_transfers"]),
        ...(servesTransferTime(chain.key) ? [] : ["block_times"]),
        ...page.notRead,
      ],
    }
  }
  if (cursor?.s === "alchemy") throw wrongSource("Alchemy's index")
  const head = await resolveBlock(client, LATEST_BLOCK)
  const resumeAt = cursor === undefined ? head.number : BigInt(cursor.to)
  const page = await logActivity(client, chain, address, resumeAt < head.number ? resumeAt : head.number, limit)
  return {
    ...base,
    source: "transfer_logs",
    items: page.items,
    items_omitted: page.omitted,
    next_cursor: page.nextTo === null ? null : encodeCursor({ s: "logs", to: String(page.nextTo) }),
    coverage: page.coverage,
    zero_value_dropped: page.poisoning,
    not_read: page.notRead,
  }
}
