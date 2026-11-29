import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import type { PinnedBlock } from "./block"
import { readMany, type CallResult } from "./multicall"
import { wordOf } from "./read.address.standards"
import { attempt } from "./read.risk.attempt"
import { entryOf, type StateEntry } from "./read.risk.state"
import { decimalsOf, textOf } from "./read.token.facts"
import { MAX_TOKEN_DECIMALS } from "./reads"
import { DECIMALS_CALL, NAME_CALL, SYMBOL_CALL, TOTAL_SUPPLY_CALL } from "./views"

/** What a contract declares of itself as a token: `null` for what it did not answer. */
export type RiskFacts = {
  name: string | null
  symbol: string | null
  decimals: number | null
  total_supply: bigint | null
  cap: bigint | null
  max_supply: bigint | null
}

/** A fact the state may not have: the function that answers it, and how its answer is kept. */
type Direct = {
  key: keyof RiskFacts
  label: string
  call: string
  apply: (facts: RiskFacts, result: CallResult | undefined) => void
}

const DIRECT: readonly Direct[] = [
  { key: "name", label: "name()", call: NAME_CALL, apply: (facts, result) => void (facts.name = textOf(result)) },
  {
    key: "symbol",
    label: "symbol()",
    call: SYMBOL_CALL,
    apply: (facts, result) => void (facts.symbol = textOf(result)),
  },
  {
    key: "decimals",
    label: "decimals()",
    call: DECIMALS_CALL,
    apply: (facts, result) => void (facts.decimals = decimalsOf(result)),
  },
  {
    key: "total_supply",
    label: "totalSupply()",
    call: TOTAL_SUPPLY_CALL,
    apply: (facts, result) => void (facts.total_supply = wordOf(result) ?? null),
  },
]

function textOfEntry(entry: StateEntry | undefined): string | null {
  return entry?.type === "string" && entry.invalid_utf8 === undefined && typeof entry.value === "string"
    ? entry.value
    : null
}

function quantityOfEntry(entry: StateEntry | undefined): bigint | null {
  if (entry === undefined || !entry.type.startsWith("uint")) return null
  return typeof entry.value === "string" && /^\d+$/.test(entry.value) ? BigInt(entry.value) : null
}

function fromState(state: readonly StateEntry[]): RiskFacts {
  const decimals = quantityOfEntry(entryOf(state, "decimals"))
  return {
    name: textOfEntry(entryOf(state, "name")),
    symbol: textOfEntry(entryOf(state, "symbol")),
    decimals: decimals === null || decimals > MAX_TOKEN_DECIMALS ? null : Number(decimals),
    total_supply: quantityOfEntry(entryOf(state, "totalSupply")),
    cap: quantityOfEntry(entryOf(state, "cap")),
    max_supply: quantityOfEntry(entryOf(state, "maxSupply")),
  }
}

/**
 * The name, symbol, decimals and supply figures of the contract at `block`: what its state getters answered
 * (`cap` and `maxSupply` only from there), and what they did not give (no verified ABI, or a getter that is not in it)
 * from one batch of reads at the same block, as `token` reads them. `complete` is false, and `unknowns` says so, when
 * that batch failed: a fact that was not read is then `null`, which says nothing of the token.
 */
export async function readFacts(
  client: JsonRpcClient,
  chain: EvmChain,
  address: string,
  block: PinnedBlock,
  state: readonly StateEntry[],
): Promise<{ facts: RiskFacts; complete: boolean; unknowns: string[] }> {
  const facts = fromState(state)
  const wanted = DIRECT.filter(({ key }) => facts[key] === null)
  if (wanted.length === 0) return { facts, complete: true, unknowns: [] }
  const read = await attempt(() =>
    readMany(
      client,
      chain,
      wanted.map(({ call }) => ({ to: address, data: call })),
      block.tag,
    ),
  )
  if (!read.ok) {
    return {
      facts,
      complete: false,
      unknowns: [`${wanted.map(({ label }) => label).join(", ")} could not be read (${read.reason})`],
    }
  }
  wanted.forEach(({ apply }, index) => apply(facts, read.value[index]))
  return { facts, complete: true, unknowns: [] }
}
