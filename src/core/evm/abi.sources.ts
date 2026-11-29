import type { EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { ETHERSCAN_KEY_VARIABLE, keyFrom } from "../rpc/providers"
import { readEtherscan } from "./abi.etherscan"
import { readSourcify } from "./abi.sourcify"
import type { SourceDeps, SourceName, SourceReason, VerifiedContract, VerifiedLookup } from "./abi.sources.types"
import { parseEvmAddress } from "./address"

export type {
  Notice,
  NotReadLookup,
  SourceDeps,
  SourceName,
  SourceReason,
  UnverifiedLookup,
  VerifiedContract,
  VerifiedLookup,
} from "./abi.sources.types"

/** The most verified answers kept in the process, the least recently used going first. */
const CACHE_ENTRIES = 200

const cache = new Map<string, VerifiedContract>()

/** Forgets every cached verified answer; tests use it so one test's answers do not reach another's. */
export function resetVerifiedCache(): void {
  cache.clear()
}

function remember(key: string, contract: VerifiedContract): void {
  cache.delete(key)
  cache.set(key, contract)
  if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value as string)
}

/** What asking one source came to: the contract, none verified there, or a failure already written to `failures`. */
type Attempt = { found: VerifiedContract } | { found: null; failed: boolean }

async function attempt(
  source: SourceName,
  read: () => Promise<VerifiedContract | null>,
  failures: SourceReason[],
): Promise<Attempt> {
  try {
    const found = await read()
    return found ? { found } : { found: null, failed: false }
  } catch (error) {
    if (!(error instanceof ToolError)) throw error
    failures.push({ source, reason: `${error.code}: ${error.message}` })
    return { found: null, failed: true }
  }
}

/**
 * Whether the contract at `address` on `chain` is verified, and its ABI: Sourcify first, then Etherscan when
 * Sourcify did not verify it (a 404 or a failure) and `ETHERSCAN_API_KEY` is set. `verified` carries the ABI and what the
 * source says of the contract; `unverified` only when every source asked answered "not verified" (Etherscan
 * unchecked without a key is named in `unchecked`); `not_read` when a source failed and none said verified, so a
 * failure is never read as "unverified". Verified answers are kept in a process-wide cache (200 entries, by chain
 * and address); `unverified` and `not_read` never are.
 */
export async function lookupVerified(chain: EvmChain, address: string, deps: SourceDeps = {}): Promise<VerifiedLookup> {
  const checksummed = parseEvmAddress(address)
  const key = `${chain.chainId}:${checksummed}`
  const cached = cache.get(key)
  if (cached) {
    remember(key, cached)
    return cached
  }
  const failures: SourceReason[] = []
  const checked: SourceName[] = []
  const unchecked: SourceReason[] = []
  const sourcify = await attempt("sourcify", () => readSourcify(chain, checksummed, deps), failures)
  if (sourcify.found) {
    remember(key, sourcify.found)
    return sourcify.found
  }
  if (!sourcify.failed) checked.push("sourcify")
  if (keyFrom(deps.env ?? process.env, ETHERSCAN_KEY_VARIABLE) === undefined) {
    unchecked.push({ source: "etherscan", reason: `no ${ETHERSCAN_KEY_VARIABLE}` })
  } else {
    const etherscan = await attempt("etherscan", () => readEtherscan(chain, checksummed, deps), failures)
    if (etherscan.found) {
      remember(key, etherscan.found)
      return etherscan.found
    }
    if (!etherscan.failed) checked.push("etherscan")
  }
  return failures.length > 0 ? { status: "not_read", failures } : { status: "unverified", checked, unchecked }
}
