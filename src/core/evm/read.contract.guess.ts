import type { JsonRpcClient } from "../rpc/client"
import { bytesOfHex } from "./abi"
import { lookupSignatures } from "./abi.signatures"
import type { SourceDeps } from "./abi.sources.types"
import { atBlock, type PinnedBlock } from "./block"
import { scrapeSelectors } from "./contract.selectors"
import type { NamedFunction } from "./contract.powers"
import type { ResolvedAbi } from "./proxy"
import type { ContractResult } from "./read.contract.schema"
import { codeAt } from "./reads"

/** What guessing the functions of an unverified contract came to. */
export type Guess = {
  guessed: NonNullable<ContractResult["guessed"]>
  /** Every name the database offered for any selector, for the powers they suggest. */
  candidates: NamedFunction[]
  not_read: string[]
}

const EMPTY_CODE = "0x"

/** The code to read selectors from: the implementation's when the contract is a proxy whose implementation has code, else its own. */
async function codeToRead(
  client: JsonRpcClient,
  address: string,
  resolved: ResolvedAbi,
  block: PinnedBlock,
): Promise<{ from: Guess["guessed"]["from"]; address: string; code: string; note?: string }> {
  const implementation = resolved.implementation_address
  if (implementation !== null && implementation !== address) {
    const code = await atBlock(client, block, () => codeAt(client, implementation, block.tag))
    if (code !== EMPTY_CODE) return { from: "implementation", address: implementation, code }
    const own = await atBlock(client, block, () => codeAt(client, address, block.tag))
    return {
      from: "contract",
      address,
      code: own,
      note: `the implementation ${implementation} holds no code at this block, so the proxy's own code was read`,
    }
  }
  return { from: "contract", address, code: await atBlock(client, block, () => codeAt(client, address, block.tag)) }
}

/**
 * For a contract with no verified ABI: the selectors its code (its implementation's, for a proxy, at the same block)
 * compares calldata against, and the names Sourcify's signature database gives them, up to 3 each. Both are guesses: a
 * selector may be no function, and a name may only share its hash. A selector whose lookup failed has `null` names and
 * is named in `not_read`, never read as unknown.
 */
export async function guessFunctions(
  client: JsonRpcClient,
  address: string,
  resolved: ResolvedAbi,
  block: PinnedBlock,
  deps: SourceDeps,
): Promise<Guess> {
  const { from, address: source, code, note } = await codeToRead(client, address, resolved, block)
  const { selectors, omitted } = scrapeSelectors(bytesOfHex(code) ?? new Uint8Array())
  const lookup = await lookupSignatures(selectors, [], deps)
  const failures = new Map<string, number>()
  const candidates: NamedFunction[] = []
  const functions = selectors.map((selector) => {
    const answer = lookup.functions.get(selector)
    if (answer?.status !== "read") {
      const reason = answer?.status === "not_read" ? answer.reason : "no answer"
      failures.set(reason, (failures.get(reason) ?? 0) + 1)
      return { selector, signatures: null }
    }
    for (const candidate of answer.candidates) {
      candidates.push({ name: candidate.item.name, signature: candidate.signature })
    }
    return { selector, signatures: answer.candidates.map((candidate) => candidate.signature) }
  })
  return {
    guessed: { from, address: source, selectors: selectors.length + omitted, selectors_omitted: omitted, functions },
    candidates,
    not_read: [
      ...(note === undefined ? [] : [note]),
      ...[...failures].map(
        ([reason, count]) => `signature lookup of ${count} selector${count === 1 ? "" : "s"}: ${reason}`,
      ),
    ],
  }
}
