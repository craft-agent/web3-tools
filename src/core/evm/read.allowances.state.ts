import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { bytesOfHex, readWord, WORD_BYTES } from "./abi"
import type { PinnedBlock } from "./block"
import { readMany, type BatchCall, type CallResult } from "./multicall"
import { wordOf } from "./read.address.standards"
import type { ApprovalPair } from "./read.allowances.pairs"
import { allowanceCall, isApprovedForAllCall, permit2AllowanceCall } from "./views"

/** An ERC-20 allowance at or above this is what wallets mean by "no limit". */
const UNLIMITED_ERC20 = 2n ** 255n

/** The largest amount Permit2 holds: a `uint160`. */
const UNLIMITED_PERMIT2 = 2n ** 160n - 1n

const PERMIT2_RESULT_WORDS = 3

/** An approval that is still in force at the block. */
export type ActiveApproval =
  | { kind: "allowance"; token: string; spender: string; amount: bigint; unlimited: boolean }
  | { kind: "operator"; token: string; spender: string }
  | {
      kind: "permit2"
      token: string
      spender: string
      amount: bigint
      unlimited: boolean
      expiration: bigint
      nonce: bigint
    }

/** What the current state of the pairs came to. */
export type ApprovalState = {
  active: ActiveApproval[]
  /** Pairs now 0, false or expired. */
  cleared: number
  /** Pairs whose contract did not answer, which are neither listed nor counted as cleared. */
  unreadable: number
}

function callOf(chain: EvmChain, owner: string, pair: ApprovalPair): BatchCall {
  if (pair.kind === "permit2") {
    return { to: chain.permit2 as string, data: permit2AllowanceCall(owner, pair.token, pair.spender) }
  }
  return {
    to: pair.token,
    data: pair.kind === "operator" ? isApprovedForAllCall(owner, pair.spender) : allowanceCall(owner, pair.spender),
  }
}

/** Permit2's `(amount, expiration, nonce)`; `undefined` for an answer that is not three words. */
function permit2Words(result: CallResult): [bigint, bigint, bigint] | undefined {
  const bytes = result.ok ? bytesOfHex(result.data) : undefined
  if (!bytes || bytes.length < PERMIT2_RESULT_WORDS * WORD_BYTES) return undefined
  return [readWord(bytes, 0), readWord(bytes, 1), readWord(bytes, 2)]
}

function stateOf(
  pair: ApprovalPair,
  result: CallResult,
  block: PinnedBlock,
): ActiveApproval | "cleared" | "unreadable" {
  const { kind, token, spender } = pair
  if (kind === "permit2") {
    const words = permit2Words(result)
    if (!words) return "unreadable"
    const [amount, expiration, nonce] = words
    if (amount === 0n || BigInt(block.timestamp) > expiration) return "cleared"
    return { kind, token, spender, amount, unlimited: amount === UNLIMITED_PERMIT2, expiration, nonce }
  }
  const answer = wordOf(result)
  if (answer === undefined) return "unreadable"
  if (answer === 0n) return "cleared"
  return kind === "operator"
    ? { kind, token, spender }
    : { kind, token, spender, amount: answer, unlimited: answer >= UNLIMITED_ERC20 }
}

/**
 * The current state of each pair at `block`, in one batch: `allowance(owner, spender)` of the token,
 * `isApprovedForAll(owner, operator)` of the collection, and Permit2's `allowance(owner, token, spender)` with its
 * expiry judged against the block's own time. A pair that is now 0, false or expired is `cleared`; one whose contract
 * does not answer is `unreadable`, never cleared.
 */
export async function readApprovalState(
  client: JsonRpcClient,
  chain: EvmChain,
  owner: string,
  pairs: readonly ApprovalPair[],
  block: PinnedBlock,
): Promise<ApprovalState> {
  const results = await readMany(
    client,
    chain,
    pairs.map((pair) => callOf(chain, owner, pair)),
    block.tag,
  )
  const states = pairs.map((pair, index) => stateOf(pair, results[index] as CallResult, block))
  return {
    active: states.filter((state): state is ActiveApproval => typeof state !== "string"),
    cleared: states.filter((state) => state === "cleared").length,
    unreadable: states.filter((state) => state === "unreadable").length,
  }
}
