import { SOLANA_PROGRAMS } from "../chains/solana"
import type { KnownDecoding } from "./decode.known"
import type { RawInstruction } from "./read.decode"
import type { DecodeResult } from "./read.decode.schema"

type Budget = NonNullable<DecodeResult["compute_budget"]>

/** A compute budget as read from a transaction, with the notes on how it was read. */
export type BudgetRead = { budget: DecodeResult["compute_budget"]; notes: string[] }

const VERSION_1_IGNORES_INSTRUCTIONS =
  "A version 1 message takes its compute budget from its own configuration: its Compute Budget instructions are ignored."

/**
 * What the Compute Budget instructions set, from all the instructions: the first of each kind, and a note for each
 * kind set twice (the cluster rejects that). `null` when there are none.
 */
export function budgetOf(raw: readonly RawInstruction[], knowns: readonly (KnownDecoding | undefined)[]): BudgetRead {
  const budget: Budget = {
    unit_limit: null,
    unit_price_micro_lamports: null,
    priority_fee_lamports: null,
    heap_bytes: null,
    loaded_accounts_data_bytes: null,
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
    if (known.name === "SetLoadedAccountsDataSizeLimit") {
      if (budget.loaded_accounts_data_bytes === null) budget.loaded_accounts_data_bytes = Number(known.args.bytes)
      else twice.add("the loaded accounts data size limit")
    }
  })
  return {
    budget: found ? budget : null,
    notes: [...twice].map((what) => `The transaction sets ${what} more than once; the cluster rejects that.`),
  }
}

/** What a version 1 message sets in its own configuration; `null` for each field it leaves unset. */
export type MessageConfig = {
  /** The whole priority fee, in lamports. */
  priorityFee: bigint | null
  unitLimit: number | null
  loadedAccountsDataBytes: number | null
  heapBytes: number | null
}

/**
 * The compute budget of a version 1 message, which is its own configuration: `null` when it sets nothing. The unit
 * price is always `null`, since the priority fee is a total. `programs` are the programs of its instructions: the
 * cluster ignores a Compute Budget instruction in such a message, and a note says so when there is one.
 */
export function configuredBudget(config: MessageConfig, programs: readonly string[]): BudgetRead {
  const { priorityFee, unitLimit, loadedAccountsDataBytes, heapBytes } = config
  const sets = [priorityFee, unitLimit, loadedAccountsDataBytes, heapBytes].some((value) => value !== null)
  return {
    budget: sets
      ? {
          unit_limit: unitLimit,
          unit_price_micro_lamports: null,
          priority_fee_lamports: priorityFee === null ? null : String(priorityFee),
          heap_bytes: heapBytes,
          loaded_accounts_data_bytes: loadedAccountsDataBytes,
        }
      : null,
    notes: programs.includes(SOLANA_PROGRAMS.computeBudgetProgram) ? [VERSION_1_IGNORES_INSTRUCTIONS] : [],
  }
}
