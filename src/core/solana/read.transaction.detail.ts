import type { SolanaChain } from "../chains/solana"
import { isoTime } from "../time"
import type { JsonRpcClient } from "../rpc/client"
import { MEMO_PROGRAMS, PROGRAM_NAMES } from "./decode.known"
import { staticKey } from "./lookup"
import { budgetOf, configuredBudget, type BudgetRead } from "./read.budget"
import { memoOf, undecoded } from "./read.decode"
import { failureReason, isFailedRead } from "./read.failure"
import { solText } from "./read.format"
import { balanceChanges } from "./read.transaction.balances"
import { failingProgram, idlError, parseError, whyUnnamed } from "./read.transaction.error"
import { describeInstructions, type DescribedInstructions, type TransactionKey } from "./read.transaction.instructions"
import { fetchTransaction, type JsonInstruction, type RawMeta, type RawTransaction } from "./read.transaction.raw"
import { MAX_LOG_CHARS, MAX_LOG_LINES, type TransactionDetail } from "./read.transaction.schema"
import { unreadable } from "./reads"
import { SlotRead } from "./slot"

/** At most this many programs whose instructions nothing decoded are named in `not_read`; the rest are counted. */
const MAX_UNDECODED_PROGRAMS = 16

const HIGH_SURROGATE_FIRST = 0xd800
const HIGH_SURROGATE_LAST = 0xdbff

type Message = RawTransaction["transaction"]["message"]

/** What reading a landed transaction's details gave: all of them, or why not. */
export type DetailOutcome = TransactionDetail | { not_read: string[] }

/** Every account of the transaction in the order its instructions index them: the static keys, then the loaded writable and read only ones. */
function keysOf(message: Message, loaded: { writable: string[]; readonly: string[] }): TransactionKey[] {
  const { numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts } = message.header
  const header = {
    requiredSignatures: numRequiredSignatures,
    readonlySigned: numReadonlySignedAccounts,
    readonlyUnsigned: numReadonlyUnsignedAccounts,
  }
  const staticKeys = message.accountKeys
  return [
    ...staticKeys.map((address, index) => ({ ...staticKey({ header, staticKeys }, index), address })),
    ...loaded.writable.map((address) => ({ address, signer: false, writable: true })),
    ...loaded.readonly.map((address) => ({ address, signer: false, writable: false })),
  ]
}

function innerOf(meta: RawMeta): Map<number, JsonInstruction[]> {
  const inner = new Map<number, JsonInstruction[]>()
  for (const { index, instructions } of meta.innerInstructions ?? []) {
    inner.set(index, [...(inner.get(index) ?? []), ...instructions])
  }
  return inner
}

/** Whether every index of the record names an account of the transaction, and the balances list each of them. */
function indexesAgree(message: Message, meta: RawMeta, count: number): boolean {
  const instructions = [
    ...message.instructions,
    ...(meta.innerInstructions ?? []).flatMap((inner) => inner.instructions),
  ]
  const tokens = [...(meta.preTokenBalances ?? []), ...(meta.postTokenBalances ?? [])]
  return (
    count > 0 &&
    meta.preBalances.length === count &&
    meta.postBalances.length === count &&
    instructions.every(
      ({ programIdIndex, accounts }) => programIdIndex < count && accounts.every((index) => index < count),
    ) &&
    tokens.every(({ accountIndex }) => accountIndex < count)
  )
}

function cutLine(line: string): string {
  if (line.length <= MAX_LOG_CHARS) return line
  const last = line.charCodeAt(MAX_LOG_CHARS - 1)
  const splitsPair = last >= HIGH_SURROGATE_FIRST && last <= HIGH_SURROGATE_LAST
  return line.slice(0, splitsPair ? MAX_LOG_CHARS - 1 : MAX_LOG_CHARS)
}

function logsOf(lines: readonly string[]): Pick<TransactionDetail, "logs" | "logs_omitted" | "logs_cut"> {
  const shown = lines.slice(0, MAX_LOG_LINES)
  return {
    logs: shown.map(cutLine),
    logs_omitted: lines.length - shown.length,
    logs_cut: shown.filter((line) => line.length > MAX_LOG_CHARS).length,
  }
}

/** Why the IDL decoding is as of now, said once when any IDL was used. */
function idlNote(read: SlotRead, slot: string): string {
  const at = read.slots === undefined ? "" : ` (${read.slots.from})`
  return `The IDLs were read at the current slot${at} or come from this process's cache of the last 10 minutes, not as of the transaction's slot ${slot}: a program upgraded since may differ from its IDL.`
}

/** The compute budget of the record: its own configuration in a version 1 message, the Compute Budget instructions in any other. */
function budgetFrom(
  client: JsonRpcClient,
  raw: RawTransaction,
  programs: readonly string[],
  outer: DescribedInstructions["outer"],
): BudgetRead {
  if (raw.version !== 1) {
    return budgetOf(
      outer,
      outer.map(({ known }) => known),
    )
  }
  const config = raw.transaction.message.transactionConfig
  if (config === null || config === undefined) {
    throw unreadable(client, "getTransaction", "a version 1 transaction with its configuration")
  }
  return configuredBudget(
    {
      priorityFee: config.priorityFee === null || config.priorityFee === undefined ? null : BigInt(config.priorityFee),
      unitLimit: config.computeUnitLimit ?? null,
      loadedAccountsDataBytes: config.loadedAccountsDataSizeLimit ?? null,
      heapBytes: config.heapSize ?? null,
    },
    programs,
  )
}

async function describeTransaction(
  client: JsonRpcClient,
  chain: SolanaChain,
  raw: RawTransaction,
  meta: RawMeta,
  signal: AbortSignal | undefined,
): Promise<TransactionDetail> {
  const { message } = raw.transaction
  const keys = keysOf(message, meta.loadedAddresses ?? { writable: [], readonly: [] })
  if (!indexesAgree(message, meta, keys.length)) {
    throw unreadable(client, "getTransaction", "a transaction whose accounts, instructions and balances agree")
  }
  const logs = meta.logMessages ?? []
  const parsed = meta.err === null || meta.err === undefined ? undefined : parseError(meta.err)
  const code = parsed?.custom_code ?? null
  const outerPrograms = message.instructions.map(({ programIdIndex }) => keys[programIdIndex].address)
  const raiser =
    parsed === undefined || code === null
      ? undefined
      : failingProgram(code, parsed.instruction_index, logs, outerPrograms)
  const read = new SlotRead({ signal })
  const described = await describeInstructions(client, chain, read, {
    keys,
    outer: message.instructions,
    inner: innerOf(meta),
    firstPrograms: raiser === undefined || PROGRAM_NAMES[raiser] !== undefined ? [] : [raiser],
  })
  const { facts } = described
  const named = raiser === undefined || code === null ? undefined : idlError(facts.idls.get(raiser)?.lookup, code)
  const { budget, notes } = budgetFrom(client, raw, outerPrograms, described.outer)
  const memos = described.outer.flatMap(({ program, known }) => {
    const memo = MEMO_PROGRAMS.includes(program) ? memoOf(known) : undefined
    return memo === undefined ? [] : [memo]
  })
  const lookups = [...facts.idls.values()].map(({ lookup }) => lookup)
  const hidden = Math.max(described.undecoded.length - MAX_UNDECODED_PROGRAMS, 0)
  return {
    block_time: raw.blockTime === null || raw.blockTime === undefined ? null : isoTime(raw.blockTime),
    version: String(raw.version ?? "legacy"),
    fee: solText(chain, BigInt(meta.fee)),
    compute_units: meta.computeUnitsConsumed ?? null,
    fee_payer: keys[0].address,
    signers: message.accountKeys.slice(0, message.header.numRequiredSignatures),
    recent_blockhash: message.recentBlockhash,
    error:
      parsed === undefined
        ? null
        : {
            ...parsed,
            custom_error: raiser === undefined || named === undefined ? null : { program: raiser, ...named },
          },
    account_keys: keys.length,
    instructions: described.instructions,
    instructions_omitted: described.omitted,
    balance_changes: balanceChanges(
      chain,
      keys.map(({ address }) => address),
      meta,
    ),
    ...logsOf(logs),
    compute_budget: budget,
    memos,
    not_read: [
      ...(lookups.some(({ status }) => status === "read") ? [idlNote(read, String(raw.slot))] : []),
      ...described.undecoded
        .slice(0, MAX_UNDECODED_PROGRAMS)
        .map((program) => undecoded(program, chain, facts.idls.get(program)?.lookup)),
      ...(hidden > 0 ? [`The instructions of ${hidden} more programs are not decoded either.`] : []),
      ...(code !== null && named === undefined
        ? [whyUnnamed(raiser, code, raiser === undefined ? undefined : facts.idls.get(raiser)?.lookup)]
        : []),
      ...notes,
    ],
  }
}

/**
 * What the cluster recorded of the landed transaction `signature` (one `getTransaction` at `confirmed`): its fee, error,
 * accounts, instructions decoded as `decode` shows them with their inner instructions, balance changes, log, compute
 * budget and memos. A read that fails, a transaction the cluster does not return (which it may have pruned) and a
 * record that does not agree with itself leave the details `not_read` with the reason, never as a failed
 * transaction or an empty one.
 */
export async function readTransactionDetail(
  client: JsonRpcClient,
  chain: SolanaChain,
  signature: string,
  signal: AbortSignal | undefined,
): Promise<DetailOutcome> {
  try {
    const raw = await fetchTransaction(client, signature)
    if (raw === null || raw.meta === null) {
      return {
        not_read: [
          "The cluster did not return the transaction's record (it may have pruned it), so its fee, error, instructions, balance changes and log were not read.",
        ],
      }
    }
    return await describeTransaction(client, chain, raw, raw.meta, signal)
  } catch (error) {
    if (!isFailedRead(error)) throw error
    return { not_read: [`The transaction's record was not read: ${failureReason(error)}`] }
  }
}
