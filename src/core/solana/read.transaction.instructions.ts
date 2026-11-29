import { base58 } from "@scure/base"
import type { SolanaChain } from "../chains/solana"
import type { JsonRpcClient } from "../rpc/client"
import { decodeKnown, type KnownDecoding } from "./decode.known"
import type { ResolvedKey } from "./lookup"
import { unique } from "./read.decode"
import { describeInstruction, type InstructionInput } from "./read.decode.instruction"
import { readChainFacts, type ChainFacts } from "./read.decode.reads"
import { MAX_INSTRUCTIONS } from "./read.decode.schema"
import type { JsonInstruction } from "./read.transaction.raw"
import { MAX_INNER_INSTRUCTIONS, type OuterInstruction } from "./read.transaction.schema"
import { unreadable } from "./reads"
import type { SlotRead } from "./slot"

/** An account of the transaction, whose address is always known: the loaded ones come from the transaction's own record. */
export type TransactionKey = ResolvedKey & { address: string }

/** One instruction ready to describe: its program, accounts and data, and what decodes from the data alone. */
type Prepared = { program: string; input: InstructionInput; known: KnownDecoding | undefined }

/** What describing a transaction's instructions found. */
export type DescribedInstructions = {
  /** The first {@link MAX_INSTRUCTIONS} outer instructions, each with its first {@link MAX_INNER_INSTRUCTIONS} inner ones. */
  instructions: OuterInstruction[]
  /** Outer instructions past those. */
  omitted: number
  /** Every outer instruction's program and data, and what decodes from the data alone, for the budget and the memos. */
  outer: { program: string; data: Uint8Array; known: KnownDecoding | undefined }[]
  /** The IDLs looked up, by program. */
  facts: ChainFacts
  /** The programs of the instructions shown that nothing decoded. */
  undecoded: string[]
}

/** What to describe: the instructions as the cluster records them, and the programs whose IDLs to look up before the others. */
export type InstructionsToDescribe = {
  keys: readonly TransactionKey[]
  outer: readonly JsonInstruction[]
  inner: ReadonlyMap<number, readonly JsonInstruction[]>
  firstPrograms: readonly string[]
}

function prepare(client: JsonRpcClient, keys: readonly TransactionKey[], instruction: JsonInstruction): Prepared {
  let data: Uint8Array
  try {
    data = base58.decode(instruction.data)
  } catch {
    throw unreadable(client, "getTransaction", "a transaction with its instruction data in base58")
  }
  const program = keys[instruction.programIdIndex]
  return {
    program: program.address,
    input: { program, accounts: instruction.accounts.map((index) => keys[index]), data },
    known: decodeKnown(program.address, data),
  }
}

/**
 * The instructions of a transaction as `decode` shows them: a known program's from the data alone, any other
 * through its IDL, and the rest as unknown. The IDLs of the programs nothing else decodes (those in `firstPrograms`
 * first) are looked up in one request at `read`'s slot, for at most eight programs: they are the IDLs as of now, not
 * as of the slot the transaction landed in. At most 64 outer instructions are shown, each with at most 64 inner ones,
 * and the rest are counted.
 */
export async function describeInstructions(
  client: JsonRpcClient,
  chain: SolanaChain,
  read: SlotRead,
  { keys, outer: outerInstructions, inner, firstPrograms }: InstructionsToDescribe,
): Promise<DescribedInstructions> {
  const outer = outerInstructions.map((instruction) => prepare(client, keys, instruction))
  const shown = outer.slice(0, MAX_INSTRUCTIONS)
  const innerShown = shown.map((_, index) =>
    (inner.get(index) ?? []).slice(0, MAX_INNER_INSTRUCTIONS).map((instruction) => prepare(client, keys, instruction)),
  )
  const unknown = [...shown, ...innerShown.flat()].filter(({ known }) => known === undefined)
  const programs = unique([...firstPrograms, ...unknown.map(({ program }) => program)])
  const facts = await readChainFacts(client, read, chain.key, [], programs)
  const describe = ({ input, known, program }: Prepared) => describeInstruction(input, known, facts.idls.get(program))
  const instructions = shown.map((prepared, index) => ({
    ...describe(prepared),
    inner_instructions: innerShown[index].map(describe),
    inner_instructions_omitted: Math.max((inner.get(index)?.length ?? 0) - MAX_INNER_INSTRUCTIONS, 0),
  }))
  const described = instructions.flatMap((instruction) => [instruction, ...instruction.inner_instructions])
  return {
    instructions,
    omitted: Math.max(outer.length - MAX_INSTRUCTIONS, 0),
    outer: outer.map(({ program, input, known }) => ({ program, data: input.data, known })),
    facts,
    undecoded: unique(
      described.flatMap(({ source, program }) =>
        source === "unknown" && program.address !== null ? [program.address] : [],
      ),
    ),
  }
}
