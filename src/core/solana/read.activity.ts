import { z } from "zod"
import { solanaChain, type SolanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { solanaClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import { HELIUS_KEY_VARIABLE } from "../rpc/providers"
import type { ToolContext } from "../tool"
import { parseSolanaAddress } from "./address"
import { decodeCursor, encodeCursor, type ActivityCursor, type ActivitySource } from "./read.activity.cursor"
import { activityItem, listedFrom, signatureOf, type ListedTransaction } from "./read.activity.items"
import { DEFAULT_LIMIT, MAX_LIMIT, type ActivityItem, type ActivityResult } from "./read.activity.schema"
import { failureReason, isFailedRead } from "./read.failure"
import { fetchTransaction, rawTransactionSchema, type RawTransaction } from "./read.transaction.raw"
import { COMMITMENT, MAX_TRANSACTION_VERSION, readAnswer, unreadable, wholeNumber } from "./reads"

/** The most transactions of one page that are read in full without Helius: each is a request of a rate-limited endpoint, made one after another. */
export const MAX_DETAILED = 20

const SIGNATURES_METHOD = "getSignaturesForAddress"
const HELIUS_METHOD = "getTransactionsForAddress"

/** What `activity` takes: the cluster's key, the address and a page's size and resume point; all optional until the method needs them. */
export type ActivityArgs = { chain?: string; address?: string; limit?: number; cursor?: string }

const listedSchema = z.array(
  z.object({
    signature: z.string(),
    slot: wholeNumber,
    err: z.unknown(),
    memo: z.string().nullish(),
    blockTime: wholeNumber.nullish(),
  }),
)

const heliusSchema = z.object({ data: z.array(rawTransactionSchema), paginationToken: z.string().nullish() })

const NOT_IN_SIGNATURES = `The cluster's list of signatures holds only the transactions that name the address, so one that only changes its token accounts (an incoming token transfer) is not listed; ${HELIUS_KEY_VARIABLE} lists those.`

function limitOf(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ToolError(
      "invalid_argument",
      `\`limit\` is a whole number from 1 to ${MAX_LIMIT}; ${DEFAULT_LIMIT} by default.`,
    )
  }
  return limit
}

type Page = { items: ActivityItem[]; detailsNotRead: number; next: ActivityCursor | null; notRead: string[] }

/** `getTransactionsForAddress` in full, newest first: each entry is a record, so no request follows. */
async function heliusPage(
  client: JsonRpcClient,
  chain: SolanaChain,
  address: string,
  limit: number,
  position: string | undefined,
): Promise<Page> {
  const config = {
    transactionDetails: "full",
    encoding: "json",
    maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
    sortOrder: "desc",
    limit,
    filters: { tokenAccounts: "balanceChanged" },
    ...COMMITMENT,
    ...(position === undefined ? {} : { paginationToken: position }),
  }
  const answer = heliusSchema.safeParse(await client.call(HELIUS_METHOD, [address, config]))
  if (!answer.success) throw unreadable(client, HELIUS_METHOD, "a list of transactions")
  const items = answer.data.data.map((raw) => {
    const signature = signatureOf(raw)
    if (signature === undefined) throw unreadable(client, HELIUS_METHOD, "a transaction with a signature")
    return activityItem(chain, address, listedFrom(signature, raw), raw)
  })
  const unread = items.filter(({ detailed }) => !detailed).length
  const next = answer.data.paginationToken
  return {
    items: items.map(({ item }) => item),
    detailsNotRead: unread,
    next: next === undefined || next === null || next === "" ? null : { s: "helius", t: next },
    notRead:
      unread === 0
        ? []
        : [
            `${unread} records did not agree with themselves (their accounts and balances), so they are listed without details.`,
          ],
  }
}

/** The records of the first {@link MAX_DETAILED} of `listed`, one after another; a failure stops at a rate limit, and each is `null` where it was not read. */
async function recordsOf(
  client: JsonRpcClient,
  listed: readonly ListedTransaction[],
): Promise<{ records: (RawTransaction | null)[]; failures: string[] }> {
  const records: (RawTransaction | null)[] = []
  const failures: string[] = []
  for (const { signature } of listed.slice(0, MAX_DETAILED)) {
    try {
      records.push(await fetchTransaction(client, signature))
    } catch (error) {
      if (!isFailedRead(error)) throw error
      records.push(null)
      failures.push(failureReason(error))
      if (error.code === "rate_limited") break
    }
  }
  return { records, failures }
}

/** `getSignaturesForAddress`, then the record of the first {@link MAX_DETAILED} of its transactions, one at a time. */
async function rpcPage(
  client: JsonRpcClient,
  chain: SolanaChain,
  address: string,
  limit: number,
  before: string | undefined,
): Promise<Page> {
  const config = { ...COMMITMENT, limit, ...(before === undefined ? {} : { before }) }
  const entries = await readAnswer(client, SIGNATURES_METHOD, [address, config], listedSchema, "a list of signatures")
  const listed = entries.map(({ memo, ...entry }) => ({ ...entry, memo: memo ?? null }))
  const { records, failures } = await recordsOf(client, listed)
  const built = listed.map((entry, index) => activityItem(chain, address, entry, records[index] ?? null))
  const beyond = Math.max(listed.length - MAX_DETAILED, 0)
  const unrequested = Math.min(listed.length, MAX_DETAILED) - records.length
  const pruned = records.filter((record) => record === null).length - failures.length
  const disagreeing = built.filter(({ detailed }, index) => !detailed && (records[index] ?? null) !== null).length
  const last = listed.at(-1)
  return {
    items: built.map(({ item }) => item),
    detailsNotRead: built.filter(({ detailed }) => !detailed).length,
    next: listed.length === limit && last !== undefined ? { s: "rpc", b: last.signature } : null,
    notRead: [
      ...(beyond === 0
        ? []
        : [
            `${beyond} transactions beyond the first ${MAX_DETAILED} are listed without their record: each is a request of a rate-limited endpoint; ${HELIUS_KEY_VARIABLE} reads them all in one.`,
          ]),
      ...(failures.length === 0
        ? []
        : [`${failures.length + unrequested} records were not read: the first failed with ${failures[0]}`]),
      ...(pruned === 0 ? [] : [`${pruned} records were not returned by the node, which may have pruned them.`]),
      ...(disagreeing === 0
        ? []
        : [`${disagreeing} records did not agree with themselves, so they are listed without details.`]),
      NOT_IN_SIGNATURES,
    ],
  }
}

/**
 * A page of the transactions that name `address`, newest first, at most `limit` (20 by default, 100 at most). With a
 * Helius key they come from `getTransactionsForAddress` in full
 * (https://www.helius.dev/docs/rpc/gettransactionsforaddress: `transactionDetails`, `encoding`,
 * `maxSupportedTransactionVersion`, `sortOrder`, `limit`, `paginationToken` and the `tokenAccounts` filter in the
 * request; `data` and `paginationToken` in the reply), which also lists the transactions that only change the address's
 * token accounts; else from `getSignaturesForAddress` (`limit`, `before`), with the record of the first 20 only, the
 * rest counted in `details_not_read`. `cursor` resumes the source that made it, and one made by the other is
 * `invalid_argument`. Each item says what the transaction did to the address: its SOL and token changes, the programs
 * it called, its memo and whether the address signed.
 */
export async function readActivity(args: ActivityArgs, ctx: ToolContext, deps: RpcDeps): Promise<ActivityResult> {
  if (args.chain === undefined || args.address === undefined) {
    throw new ToolError("invalid_argument", 'Method "activity" needs `chain` and `address`.')
  }
  const chain = solanaChain(args.chain)
  const address = parseSolanaAddress(args.address, "address")
  const limit = limitOf(args.limit)
  const client = solanaClient(chain, { ...deps, signal: ctx.signal })
  const source: ActivitySource = client.provider === "helius" ? "helius" : "rpc"
  const cursor = args.cursor === undefined ? undefined : decodeCursor(args.cursor, source)
  const page =
    source === "helius"
      ? await heliusPage(client, chain, address, limit, cursor?.s === "helius" ? cursor.t : undefined)
      : await rpcPage(client, chain, address, limit, cursor?.s === "rpc" ? cursor.b : undefined)
  return {
    chain: chain.key,
    address,
    source,
    items: page.items,
    next_cursor: page.next === null ? null : encodeCursor(page.next),
    details_not_read: page.detailsNotRead,
    not_read: page.notRead,
  }
}
