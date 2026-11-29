import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import type { PinnedBlock } from "./block"
import { nativeBalances, readMany } from "./multicall"
import { wordOf } from "./read.address.standards"
import { readTokenLabels, type TokenLabel } from "./read.token.facts"
import { balanceOfCall } from "./views"

/** A token an address holds at the pinned block: what it holds, and what the token declares of itself. */
export type Holding = TokenLabel & { address: string; raw: bigint }

/** What an address holds at one block. */
export type Holdings = {
  native: bigint
  /** Tokens with a balance above 0, in the order the candidates came. */
  tokens: Holding[]
  /** Candidates whose balance is 0, which are dropped. */
  zero: number
  /** Candidates that did not answer `balanceOf` (they are no ERC-20, or no longer exist): not dropped as zero, and counted. */
  unanswered: number
}

/**
 * The native balance of `owner` and its balance of each of `candidates`, all at `block`: `balanceOf` of every
 * candidate in one batch, then the symbol and decimals of those with a balance. A candidate that does not answer is
 * counted in `unanswered`, never taken for a zero balance.
 */
export async function readHoldings(
  client: JsonRpcClient,
  chain: EvmChain,
  owner: string,
  candidates: readonly string[],
  block: PinnedBlock,
): Promise<Holdings> {
  const [native] = await nativeBalances(client, chain, [owner], block.tag)
  const calls = candidates.map((to) => ({ to, data: balanceOfCall(owner) }))
  const answers = (await readMany(client, chain, calls, block.tag)).map(wordOf)
  const held = candidates.flatMap((address, index) => {
    const raw = answers[index]
    return raw === undefined || raw === 0n ? [] : [{ address, raw }]
  })
  const labels = await readTokenLabels(
    client,
    chain,
    held.map(({ address }) => address),
    block.tag,
  )
  return {
    native: native as bigint,
    tokens: held.map((holding, index) => ({ ...holding, ...(labels[index] as TokenLabel) })),
    zero: answers.filter((raw) => raw === 0n).length,
    unanswered: answers.filter((raw) => raw === undefined).length,
  }
}
