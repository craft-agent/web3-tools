import type { z } from "zod"
import { evmChain, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { sameIdentifier } from "../ledger/rows"
import { readLedger, type LedgerRow } from "../ledger/store"
import { evmClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import { requireRuntime } from "../runtime"
import { isoTime } from "../time"
import type { ToolContext } from "../tool"
import { decodeCalldata } from "./abi.decode"
import type { SourceDeps } from "./abi.sources.types"
import { HASH_PATTERN, resolveBlock, type PinnedBlock } from "./block"
import { resolvedAbiSummary } from "./read.decode"
import { nativeText } from "./read.format"
import { abiReaderAt, type AbiReader } from "./read.transaction.abi"
import { authorizationEntries } from "./read.transaction.authorizations"
import { readChanges } from "./read.transaction.changes"
import { readEvents } from "./read.transaction.events"
import { readFees } from "./read.transaction.fees"
import {
  blockBaseFee,
  parseNodeReceipt,
  parseNodeTransaction,
  type NodeReceipt,
  type NodeTransaction,
} from "./read.transaction.node"
import { replayRevert } from "./read.transaction.revert"
import { TRANSACTION_NOT_READ, type ledgerPartSchema, type transactionSchema } from "./read.transaction.schema"
import { LATEST_BLOCK, parseQuantity } from "./reads"
import { transactionUrl } from "./send.lookup"

type Result = z.output<typeof transactionSchema>
type NotRead = (typeof TRANSACTION_NOT_READ)[number]

/** What `transaction` takes: the chain's key and the hash, both optional until the method needs them. */
export type TransactionArgs = { chain?: string; hash?: string }

function ledgerPart(row: LedgerRow): z.output<typeof ledgerPartSchema> {
  const { id, outcome, kind, sender, recipient, token, amount, nonce, created_at, updated_at } = row
  return { row: id, outcome, kind, sender, recipient, token, amount, nonce, created_at, updated_at }
}

/** The ledger's row of the transaction, when the call has a ledger and it holds one; a read never writes the ledger. */
async function ledgerOf(
  ctx: ToolContext,
  chain: EvmChain,
  hash: string,
): Promise<z.output<typeof ledgerPartSchema> | null> {
  if (!ctx.runtime || !ctx.stateDir) return null
  const { stateDir } = requireRuntime(ctx, "Reading the ledger")
  const rows = await readLedger(stateDir)
  const row = rows.find(
    (held) => held.family === "evm" && held.chain === chain.key && sameIdentifier("evm", held.hash, hash),
  )
  return row === undefined ? null : ledgerPart(row)
}

/** The fields the transaction itself gives, whether or not it has landed. */
function ownFields(chain: EvmChain, tx: NodeTransaction) {
  return {
    type: tx.type,
    from: tx.from,
    to: tx.to,
    nonce: String(tx.nonce),
    value: nativeText(chain, tx.value),
    ...(tx.authorizations ? { authorizations: authorizationEntries(tx.authorizations) } : {}),
  }
}

/** The data of `tx` decoded as a call, through the ABI of its `to` (`abi`, when the node kept the state to read it); `null` where there is no call. */
async function callOf(tx: NodeTransaction, block: PinnedBlock, abiAt: AbiReader, deps: SourceDeps) {
  if (tx.to === null || tx.data === "0x") return { call: null, unread: false }
  const resolved = await abiAt(tx.to)
  const { decoding, signatures } = await decodeCalldata(tx.data, { abi: resolved?.abi, deps })
  return {
    call: { block: String(block.number), abi: resolved ? resolvedAbiSummary(resolved) : null, decoding, signatures },
    unread: resolved === undefined,
  }
}

function notReadList(names: Iterable<NotRead>): NotRead[] {
  const unread = new Set(names)
  return TRANSACTION_NOT_READ.filter((name) => unread.has(name))
}

/** A transaction the node holds without a result: what it asks for, its data decoded at the latest block, and nothing from a receipt. */
async function pendingFields(
  chain: EvmChain,
  client: JsonRpcClient,
  tx: NodeTransaction,
  deps: SourceDeps,
): Promise<Partial<Result>> {
  const own = ownFields(chain, tx)
  const gas = readFees(chain, tx, undefined, null).gas
  const hasCall = tx.to !== null && tx.data !== "0x"
  const pinned = hasCall ? await resolveBlock(client, LATEST_BLOCK) : undefined
  const { call, unread } = pinned
    ? await callOf(tx, pinned, abiReaderAt(chain, client, pinned, deps), deps)
    : { call: null, unread: false }
  return {
    ...own,
    position: null,
    time: null,
    created_contract: null,
    gas,
    fee: null,
    call,
    not_read: notReadList(["internal_transfers", ...(unread ? (["call_abi"] as const) : [])]),
  }
}

/** A transaction that landed: its fields, fee, decoded call and events, revert, and what moved. */
async function landedFields(
  chain: EvmChain,
  client: JsonRpcClient,
  tx: NodeTransaction,
  receipt: NodeReceipt,
  deps: SourceDeps,
): Promise<Partial<Result>> {
  const pinned = await resolveBlock(client, Number(receipt.block))
  const reading = readFees(chain, tx, receipt, await blockBaseFee(client, pinned.tag))
  const abiAt = abiReaderAt(chain, client, pinned, deps)
  const [call, events, revert, changes] = await Promise.all([
    callOf(tx, pinned, abiAt, deps),
    readEvents(receipt.logs, abiAt, deps),
    receipt.status === 0
      ? (tx.to === null ? Promise.resolve(undefined) : abiAt(tx.to)).then((abi) =>
          replayRevert(client, tx, receipt.block, abi, deps),
        )
      : undefined,
    readChanges(client, chain, tx, receipt, reading.paid, pinned),
  ])
  const unread: NotRead[] = ["internal_transfers", ...reading.notRead]
  if (call.unread) unread.push("call_abi")
  if (events.abiUnread) unread.push("event_abi")
  if (changes.factsUnread) unread.push("token_facts")
  return {
    ...ownFields(chain, tx),
    position: receipt.position,
    time: isoTime(pinned.timestamp),
    created_contract: receipt.contractAddress,
    gas: reading.gas,
    fee: reading.fee,
    call: call.call,
    events: events.events,
    events_omitted: events.eventsOmitted,
    emitters: events.emitters,
    abi_lookups_omitted: events.abiLookupsOmitted,
    ...(revert ? { revert } : {}),
    balance_changes: changes.balanceChanges,
    nft_transfers: changes.nftTransfers,
    nft_transfers_omitted: changes.nftTransfersOmitted,
    not_read: notReadList(unread),
  }
}

/**
 * Where the transaction `hash` stands on `chain`: `confirmed` or `failed` with its block and confirmations once it
 * has a receipt, `pending` while the node holds it without one, `not_found` when it knows nothing. For a transaction
 * the node knows it adds what the transaction and its receipt say: its type, parties, value, gas and fee (burned,
 * priority and, where the receipt gives it, the L1 data fee), its data decoded as a call through the verified ABI of its
 * `to` at its block, every log decoded (at most 100, the ABI of at most 6 emitters looked up), for a failed one the
 * revert reason by replaying it at the block before its own, the native and token balance changes and the NFT
 * transfers its logs show, and the EIP-7702 authorizations it sets. Internal transfers are never read (no trace is
 * run) and `not_read` says so. A pending transaction gives only what it asks for. A hash that is not `0x` and 64 hex
 * digits, or a call without `chain` and `hash`, is `invalid_argument`.
 */
export async function readTransaction(args: TransactionArgs, ctx: ToolContext, deps: RpcDeps): Promise<Result> {
  if (args.chain === undefined || args.hash === undefined) {
    throw new ToolError("invalid_argument", 'Method "transaction" needs `chain` and `hash`.')
  }
  if (!HASH_PATTERN.test(args.hash)) {
    throw new ToolError("invalid_argument", "The hash must be 0x and 64 hex digits.")
  }
  const chain = evmChain(args.chain)
  const hash = args.hash.toLowerCase()
  const options = { ...deps, signal: ctx.signal }
  const client = evmClient(chain, options)
  const ledger = await ledgerOf(ctx, chain, hash)
  const base = { chain: chain.key, hash, explorer: transactionUrl(chain, hash), ledger }
  const [receiptAnswer, txAnswer] = await Promise.all([
    client.call<unknown>("eth_getTransactionReceipt", [hash]),
    client.call<unknown>("eth_getTransactionByHash", [hash]),
  ])
  const tx = txAnswer === null ? undefined : parseNodeTransaction(client, txAnswer)
  if (receiptAnswer === null) {
    if (!tx) return { ...base, status: "not_found", block: null, confirmations: null }
    return {
      ...base,
      status: "pending",
      block: null,
      confirmations: null,
      ...(await pendingFields(chain, client, tx, options)),
    }
  }
  const receipt = parseNodeReceipt(client, receiptAnswer)
  const head = parseQuantity(client, await client.call("eth_blockNumber"), "eth_blockNumber")
  const landed = {
    ...base,
    status: receipt.status === 1 ? ("confirmed" as const) : ("failed" as const),
    block: String(receipt.block),
    confirmations: head >= receipt.block ? Number(head - receipt.block) + 1 : 1,
  }
  return tx ? { ...landed, ...(await landedFields(chain, client, tx, receipt, options)) } : landed
}
