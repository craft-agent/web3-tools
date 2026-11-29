import type { EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { HttpService } from "../http/client"
import { isPlainObject } from "../rpc/mask"
import { ETHERSCAN_KEY_VARIABLE } from "../rpc/providers"
import { normalizeAbi } from "./abi.normalize"
import { addressOrNull, notAnswer, shortText, type SourceDeps, type VerifiedContract } from "./abi.sources.types"

/** Etherscan's V2 API, which serves every chain it covers through one endpoint and one key. */
const ETHERSCAN_BASE = "https://api.etherscan.io/v2"

/** The most of Etherscan's own words an error quotes. */
const MAX_QUOTED_CHARS = 200

/** What Etherscan answers as the ABI of a contract without verified source. */
const UNVERIFIED = /source code not verified/i
const RATE_LIMITED = /rate limit|too many|max calls/i
const KEY_REFUSED = /invalid api key|missing\/invalid api key/i
const NOT_SERVED = /not supported|upgrade your api plan|invalid chain|unsupported chain/i

/** The failure an answer with `status` 0 stands for: Etherscan answers HTTP 200 for them all. */
function refusal(chain: EvmChain, text: string): ToolError {
  if (RATE_LIMITED.test(text)) return new ToolError("rate_limited", "Etherscan is rate limiting calls.")
  if (KEY_REFUSED.test(text)) {
    return new ToolError("unauthenticated", `Etherscan refused the key in ${ETHERSCAN_KEY_VARIABLE}.`)
  }
  const quoted = JSON.stringify(text.slice(0, MAX_QUOTED_CHARS))
  if (NOT_SERVED.test(text)) {
    return new ToolError("upstream_error", `Etherscan does not serve ${chain.name} here: ${quoted}.`, {
      details: { reason: "chain_not_served" },
    })
  }
  return new ToolError("upstream_error", `Etherscan refused the lookup: ${quoted}.`)
}

function contractOf(entry: Record<string, unknown>): VerifiedContract | null {
  if (typeof entry.ABI !== "string") throw notAnswer("Etherscan", "a contract")
  if (UNVERIFIED.test(entry.ABI)) return null
  let abi: unknown
  try {
    abi = JSON.parse(entry.ABI)
  } catch {
    throw notAnswer("Etherscan", "an ABI")
  }
  if (!Array.isArray(abi)) throw notAnswer("Etherscan", "an ABI")
  const { abi: items, omitted } = normalizeAbi(abi)
  const implementation = addressOrNull(entry.Implementation)
  return {
    status: "verified",
    source: "etherscan",
    name: shortText(entry.ContractName),
    compiler: shortText(entry.CompilerVersion),
    match: null,
    abi: items,
    abi_items_dropped: omitted,
    proxy:
      entry.Proxy === "1" ? { implementations: implementation === null ? [] : [implementation], type: null } : null,
    storage_layout: null,
    notices: [],
    deployment: null,
  }
}

/**
 * The contract at `address` on `chain` as Etherscan's `getsourcecode` verified it, or `null` when it is not
 * verified there. Etherscan answers its failures with HTTP 200 and `status` 0, which are read here as what they
 * say: a rate limit is `rate_limited`, a refused key `unauthenticated`, a chain the key does not cover or any other
 * refusal `upstream_error`. Needs `ETHERSCAN_API_KEY` in `options.env`; the key is sent as the `apikey` query
 * parameter and never appears in a result or an error.
 */
export async function readEtherscan(
  chain: EvmChain,
  address: string,
  options: SourceDeps,
): Promise<VerifiedContract | null> {
  const service = new HttpService(
    { name: "Etherscan", base: ETHERSCAN_BASE, key: { variable: ETHERSCAN_KEY_VARIABLE, query: "apikey" } },
    options,
  )
  const body = await service.getJson("/api", {
    query: { chainid: String(chain.chainId), module: "contract", action: "getsourcecode", address },
  })
  if (!isPlainObject(body)) throw notAnswer("Etherscan", "a reply")
  const { status, result } = body
  if (status === "0") {
    const text = typeof result === "string" ? result : typeof body.message === "string" ? body.message : ""
    if (UNVERIFIED.test(text)) return null
    throw refusal(chain, text)
  }
  const entry: unknown = Array.isArray(result) ? result[0] : undefined
  if (status !== "1" || !isPlainObject(entry)) throw notAnswer("Etherscan", "a contract")
  return contractOf(entry)
}
