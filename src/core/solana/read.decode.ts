import { SOLANA_PROGRAMS, solanaChain, type SolanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { solanaClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { decodeKnown, MEMO_PROGRAMS, PROGRAM_NAMES, type KnownDecoding } from "./decode.known"
import type { IdlLookup } from "./idl.types"
import { resolveKeys, type ResolvedKey, type TableOutcome } from "./lookup"
import type { DecodedMessage } from "./message.decode"
import { describeInstruction, type InstructionInput } from "./read.decode.instruction"
import { subjectOf, type DecodeArgs, type DecodeSubject } from "./read.decode.input"
import { readChainFacts, type ChainFacts } from "./read.decode.reads"
import { MAX_INSTRUCTIONS, type DecodedInstruction, type DecodeResult } from "./read.decode.schema"
import { SlotRead, slotSummary } from "./slot"

export { decodeInput, type DecodeArgs } from "./read.decode.input"

/** An instruction before its accounts are resolved: the program's address, always one of the message's own, and the data. */
export type RawInstruction = { program: string; data: Uint8Array }

type Memo = DecodeResult["memos"][number]

/** `items` without repeats, in order of first appearance. */
export function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)]
}

function rawInstructions(subject: DecodeSubject): RawInstruction[] {
  if (subject.kind === "instruction") return [{ program: subject.program, data: subject.data }]
  const { message } = subject.decoded
  return message.instructions.map(({ programIndex, data }) => ({ program: message.staticKeys[programIndex], data }))
}

function plainKey(address: string): ResolvedKey {
  return { address, signer: null, writable: null }
}

/** The instructions with their accounts resolved, and how many of the loaded accounts were and were not, and what could not be. */
function resolvedInstructions(
  subject: DecodeSubject,
  raw: readonly RawInstruction[],
  tables: ReadonlyMap<string, TableOutcome>,
): { instructions: InstructionInput[]; resolved: number; unresolved: number; notRead: string[] } {
  if (subject.kind === "instruction") {
    const accounts = subject.accounts.map(plainKey)
    return {
      instructions: [{ program: plainKey(subject.program), accounts, data: subject.data }],
      resolved: 0,
      unresolved: 0,
      notRead: [],
    }
  }
  const { message } = subject.decoded
  const { keys, resolved, unresolved, notRead } = resolveKeys(message, tables)
  const instructions = message.instructions.map(({ programIndex, accountIndexes }, index) => ({
    program: keys[programIndex],
    accounts: accountIndexes.map((accountIndex) => keys[accountIndex]),
    data: raw[index].data,
  }))
  return { instructions, resolved, unresolved, notRead }
}

/** The memo a decoded Memo instruction holds; `undefined` for any other instruction or a memo that did not decode. */
export function memoOf(known: KnownDecoding | undefined): Memo | undefined {
  if (known?.name !== "Memo" || known.args === null) return undefined
  const cut = known.truncated.find(({ path }) => path === "text")
  return {
    text: String(known.args.text),
    ...(known.args.invalid_utf8 === true ? { invalid_utf8: true } : {}),
    ...(cut === undefined ? {} : { truncated_from: cut.truncated_from }),
  }
}

/**
 * What the Compute Budget instructions set, from all the instructions: the first of each kind, and a note for each
 * kind set twice (the cluster rejects that). `null` when there are none.
 */
export function budgetOf(
  raw: readonly RawInstruction[],
  knowns: readonly (KnownDecoding | undefined)[],
): { budget: DecodeResult["compute_budget"]; notes: string[] } {
  const budget = {
    unit_limit: null as number | null,
    unit_price_micro_lamports: null as string | null,
    heap_bytes: null as number | null,
  }
  const twice = new Set<string>()
  let found = false
  raw.forEach(({ program }, index) => {
    const known = knowns[index]
    if (program !== SOLANA_PROGRAMS.computeBudgetProgram || known?.args == null) return
    found = true
    if (known.name === "SetComputeUnitLimit") {
      if (budget.unit_limit === null) budget.unit_limit = Number(known.args.units)
      else twice.add("the compute unit limit")
    }
    if (known.name === "SetComputeUnitPrice") {
      if (budget.unit_price_micro_lamports === null)
        budget.unit_price_micro_lamports = String(known.args.micro_lamports)
      else twice.add("the compute unit price")
    }
    if (known.name === "RequestHeapFrame") {
      if (budget.heap_bytes === null) budget.heap_bytes = Number(known.args.bytes)
      else twice.add("the heap size")
    }
  })
  return {
    budget: found ? budget : null,
    notes: [...twice].map((what) => `The transaction sets ${what} more than once; the cluster rejects that.`),
  }
}

/** Why instructions of `program` that nothing decoded are not decoded: no IDL, one that was not read, or one that does not fit. */
export function undecoded(program: string, chain: SolanaChain, lookup: IdlLookup | undefined): string {
  const name = PROGRAM_NAMES[program]
  const subject = `Program ${program}${name === undefined ? "" : ` (${name})`}`
  if (lookup?.status === "not_read") return `${subject}: its IDL was not read: ${lookup.reason}`
  if (lookup?.status === "read") {
    return lookup.loaded.idl.format === "codama"
      ? `${subject}: its IDL is a Codama one, which is not used to decode.`
      : `${subject}: its IDL has no instruction with the discriminator of some of its instructions.`
  }
  return `${subject} is not one the package decodes and has no IDL on ${chain.key}: its instructions are not decoded.`
}

function tableSummaries(message: DecodedMessage | undefined, tables: ReadonlyMap<string, TableOutcome>) {
  return unique(message?.lookups.map(({ table }) => table) ?? []).map((address) => {
    const outcome = tables.get(address)
    const read = outcome?.status === "read" ? outcome : undefined
    return {
      address,
      status: outcome?.status ?? ("not_read" as const),
      addresses: read?.addresses.length ?? null,
      deactivated: read?.deactivated ?? false,
    }
  })
}

function describeAll(
  instructions: readonly InstructionInput[],
  knowns: readonly (KnownDecoding | undefined)[],
  facts: ChainFacts,
): DecodedInstruction[] {
  return instructions
    .slice(0, MAX_INSTRUCTIONS)
    .map((input, index) => describeInstruction(input, knowns[index], facts.idls.get(input.program?.address ?? "")))
}

/**
 * Decodes a transaction (or a bare message), or one instruction given with its program, accounts and data. Address
 * lookup tables and the IDLs of programs nothing else decodes are read together from one cluster at one slot; known
 * programs (System, Token and Token-2022, Associated Token Account, Compute Budget, Memo) decode from the data alone.
 * A lookup that fails is named in `not_read` and never read as an absence. Signature bytes are never returned.
 */
export async function readDecode(args: DecodeArgs, ctx: ToolContext, deps: RpcDeps): Promise<DecodeResult> {
  if (args.chain === undefined) throw new ToolError("invalid_argument", 'Method "decode" needs `chain`.')
  const chain = solanaChain(args.chain)
  const subject = subjectOf(args)
  const message = subject.kind === "transaction" ? subject.decoded.message : undefined
  const raw = rawInstructions(subject)
  const knowns = raw.map(({ program, data }) => decodeKnown(program, data))
  const programs = unique(
    raw.slice(0, MAX_INSTRUCTIONS).flatMap(({ program }, index) => (knowns[index] === undefined ? [program] : [])),
  )
  const tables = unique(message?.lookups.map(({ table }) => table) ?? [])
  const read = new SlotRead({ signal: ctx.signal })
  const facts = await readChainFacts(
    solanaClient(chain, { ...deps, signal: ctx.signal }),
    read,
    chain.key,
    tables,
    programs,
  )

  const { instructions: inputs, resolved, unresolved, notRead } = resolvedInstructions(subject, raw, facts.tables)
  const instructions = describeAll(inputs, knowns, facts)
  const signers = message?.staticKeys.slice(0, message.header.requiredSignatures) ?? []
  const signed = subject.kind === "transaction" ? subject.decoded.signed : []
  const { budget, notes } = budgetOf(raw, knowns)
  const undecodedPrograms = unique(
    instructions.flatMap(({ source, program }) =>
      source === "unknown" && program.address !== null ? [program.address] : [],
    ),
  )
  return {
    kind: subject.kind,
    chain: chain.key,
    slot: read.slots === undefined ? null : slotSummary(read),
    version: message?.version ?? null,
    signed: signed.length > 0 && signed.every(Boolean),
    signatures: signed.map((isSigned, index) => ({ signer: signers[index], signed: isSigned })),
    fee_payer: message?.staticKeys[0] ?? null,
    signers,
    recent_blockhash: message?.recentBlockhash ?? null,
    lookups: { tables: tableSummaries(message, facts.tables), resolved, unresolved },
    instructions,
    instructions_omitted: Math.max(inputs.length - MAX_INSTRUCTIONS, 0),
    compute_budget: budget,
    memos: raw.flatMap(({ program }, index) => {
      const memo = MEMO_PROGRAMS.includes(program) ? memoOf(knowns[index]) : undefined
      return memo === undefined ? [] : [memo]
    }),
    not_read: [
      ...notRead,
      ...notes,
      ...undecodedPrograms.map((program) => undecoded(program, chain, facts.idls.get(program)?.lookup)),
      ...(subject.kind === "transaction" && signed.length === 0
        ? ["The input is a bare message: it carries no signatures, so whether it was signed is unknown."]
        : []),
    ],
  }
}
