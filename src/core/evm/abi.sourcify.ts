import type { EvmChain } from "../chains/evm"
import { HttpService } from "../http/client"
import { isPlainObject } from "../rpc/mask"
import { cutText } from "./abi.json"
import { normalizeAbi } from "./abi.normalize"
import { canonicalSignature } from "./abi.signature"
import {
  addressOrNull,
  digitsOrNull,
  hashOrNull,
  notAnswer,
  shortText,
  type Notice,
  type SourceDeps,
  type VerifiedContract,
} from "./abi.sources.types"
import type { Abi } from "./abi.types"

/** Sourcify's server; it needs no key. */
const SOURCIFY_BASE = "https://sourcify.dev/server"

/** The parts of a verified contract the lookup reads, so the answer holds no source files. */
const FIELDS = "abi,compilation,proxyResolution,storageLayout,userdoc,devdoc,deployment"

const NOT_FOUND = 404
const DOC_SECTIONS = ["methods", "events", "errors"] as const

function implementationsOf(resolution: Record<string, unknown>): string[] {
  const listed = Array.isArray(resolution.implementations) ? (resolution.implementations as unknown[]) : []
  return listed.flatMap((entry) => {
    const address = isPlainObject(entry) ? addressOrNull(entry.address) : null
    return address === null ? [] : [address]
  })
}

function proxyOf(raw: unknown): VerifiedContract["proxy"] {
  if (!isPlainObject(raw) || raw.isProxy !== true) return null
  return { implementations: implementationsOf(raw), type: shortText(raw.proxyType) }
}

function deploymentOf(raw: unknown): VerifiedContract["deployment"] {
  if (!isPlainObject(raw)) return null
  const deployment = {
    deployer: addressOrNull(raw.deployer),
    transaction: hashOrNull(raw.transactionHash),
    block: digitsOrNull(raw.blockNumber),
  }
  return Object.values(deployment).every((value) => value === null) ? null : deployment
}

function noticesOf(abi: Abi, docs: readonly unknown[]): Notice[] {
  const signatures = new Set(abi.map(canonicalSignature))
  const notices = new Map<string, Notice>()
  for (const doc of docs) {
    if (!isPlainObject(doc)) continue
    for (const section of DOC_SECTIONS) {
      const entries = doc[section]
      if (!isPlainObject(entries)) continue
      for (const [item, entry] of Object.entries(entries)) {
        if (!signatures.has(item) || notices.has(item)) continue
        const texts = (Array.isArray(entry) ? (entry as unknown[]) : [entry]).flatMap((part) =>
          isPlainObject(part) && typeof part.notice === "string" && part.notice.trim() !== "" ? [part.notice] : [],
        )
        const [first] = texts
        if (first === undefined) continue
        const { text, cutFrom } = cutText(first)
        notices.set(item, { item, text, ...(cutFrom === undefined ? {} : { truncated_from: cutFrom }) })
      }
    }
  }
  return [...notices.values()]
}

function matchOf(raw: unknown): VerifiedContract["match"] {
  return raw === "exact_match" || raw === "match" ? raw : null
}

/**
 * The contract at `address` on `chain` as Sourcify verified it (its v2 `contract` endpoint), or `null` when Sourcify
 * has no verified contract there (a 404). A failure (a rate limit, the network, a chain Sourcify does not serve) is
 * a `ToolError` naming Sourcify.
 */
export async function readSourcify(
  chain: EvmChain,
  address: string,
  options: SourceDeps,
): Promise<VerifiedContract | null> {
  const service = new HttpService({ name: "Sourcify", base: SOURCIFY_BASE }, options)
  const body = await service.getJson(`/v2/contract/${chain.chainId}/${address}`, {
    query: { fields: FIELDS },
    absent: [NOT_FOUND],
  })
  if (body === null) return null
  if (!isPlainObject(body)) throw notAnswer("Sourcify", "a contract")
  if (!Array.isArray(body.abi)) {
    if (body.match === null) return null
    throw notAnswer("Sourcify", "a verified contract")
  }
  const { abi, omitted } = normalizeAbi(body.abi)
  const compilation = isPlainObject(body.compilation) ? body.compilation : {}
  return {
    status: "verified",
    source: "sourcify",
    name: shortText(compilation.name),
    compiler: shortText(compilation.compilerVersion),
    match: matchOf(body.match),
    abi,
    abi_items_dropped: omitted,
    proxy: proxyOf(body.proxyResolution),
    storage_layout: body.storageLayout ?? null,
    notices: noticesOf(abi, [body.userdoc, body.devdoc]),
    deployment: deploymentOf(body.deployment),
  }
}
