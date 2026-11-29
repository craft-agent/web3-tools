import { ToolError } from "../errors"
import { HttpService } from "../http/client"
import { isPlainObject } from "../rpc/mask"
import { itemSelector, itemTopic, parseSignature } from "./abi.signature"
import { notAnswer, type SourceDeps } from "./abi.sources.types"
import type { AbiItem } from "./abi.types"

/** Sourcify's signature database; it needs no key. */
const SIGNATURES_BASE = "https://api.4byte.sourcify.dev"

/** A request asks about at most this many hashes. */
const MAX_HASHES_PER_REQUEST = 100

/** Each hash keeps at most this many candidates. */
const MAX_CANDIDATES = 3

/** One name the database gives for a hash, read as an ABI item whose hash is the one asked. */
export type SignatureCandidate = {
  /** The name as the database holds it, without parameter names. */
  signature: string
  /** The name as a function item (a selector) or an event item (a topic). */
  item: AbiItem
  /** Whether a verified contract uses the name. */
  verified: boolean
}

/** What the database answered for one hash. */
export type SignatureAnswer =
  | {
      status: "read"
      /** Up to 3, those with a verified contract first. */
      candidates: SignatureCandidate[]
      /** Names that did not parse as a signature, or whose hash is not the one asked: anyone can submit a name. */
      dropped: number
      /** Valid names beyond the 3 kept. */
      omitted: number
    }
  | { status: "not_read"; reason: string }

/** The answers for the selectors and the topics asked, by hash in lower case; one that failed is `not_read`, never "no candidates". */
export type SignatureLookup = {
  functions: Map<string, SignatureAnswer>
  events: Map<string, SignatureAnswer>
}

type Hash = { kind: "function" | "event"; hash: string }

function parsed(name: string, hash: Hash): SignatureCandidate["item"] | undefined {
  try {
    const item = parseSignature(name, hash.kind)
    if (item.type !== hash.kind) return undefined
    const own = hash.kind === "function" ? itemSelector(item) : itemTopic(item)
    return own === hash.hash ? item : undefined
  } catch (error) {
    if (error instanceof ToolError) return undefined
    throw error
  }
}

function candidatesOf(hash: Hash, raw: unknown): SignatureAnswer {
  const names = Array.isArray(raw) ? (raw as unknown[]) : []
  const listed = names.flatMap((entry) =>
    isPlainObject(entry) && typeof entry.name === "string"
      ? [{ name: entry.name, verified: entry.hasVerifiedContract === true }]
      : [],
  )
  const ordered = [...listed.filter((entry) => entry.verified), ...listed.filter((entry) => !entry.verified)]
  const candidates: SignatureCandidate[] = []
  let dropped = 0
  const seen = new Set<string>()
  let omitted = 0
  for (const { name, verified } of ordered) {
    if (seen.has(name)) continue
    seen.add(name)
    const item = parsed(name, hash)
    if (item === undefined) dropped++
    else if (candidates.length < MAX_CANDIDATES) candidates.push({ signature: name, item, verified })
    else omitted++
  }
  return { status: "read", candidates, dropped, omitted }
}

async function lookupBatch(batch: readonly Hash[], deps: SourceDeps): Promise<Map<Hash, SignatureAnswer>> {
  const service = new HttpService({ name: "Sourcify's signature database", base: SIGNATURES_BASE }, deps)
  const listOf = (kind: Hash["kind"]) => {
    const hashes = batch.filter((hash) => hash.kind === kind).map((hash) => hash.hash)
    return hashes.length > 0 ? hashes.join(",") : undefined
  }
  const answers = new Map<Hash, SignatureAnswer>()
  try {
    const body = await service.getJson("/signature-database/v1/lookup", {
      query: { function: listOf("function"), event: listOf("event"), filter: "true" },
    })
    if (!isPlainObject(body) || body.ok !== true || !isPlainObject(body.result)) {
      throw notAnswer("Sourcify's signature database", "a signature lookup")
    }
    const result = body.result
    for (const hash of batch) {
      const table = result[hash.kind]
      if (!isPlainObject(table)) throw notAnswer("Sourcify's signature database", "a signature lookup")
      answers.set(hash, candidatesOf(hash, Object.hasOwn(table, hash.hash) ? table[hash.hash] : undefined))
    }
  } catch (error) {
    if (!(error instanceof ToolError)) throw error
    for (const hash of batch) answers.set(hash, { status: "not_read", reason: `${error.code}: ${error.message}` })
  }
  return answers
}

/**
 * The names Sourcify's signature database gives for the 4-byte `selectors` (functions and errors) and the 32-byte
 * `topics` (events), as candidates: at most 3 each, those with a verified contract first, each parsed with
 * `parseSignature` and checked to have the hash asked. Names that do not are dropped and counted. The hashes go in
 * requests of at most 100; a request that fails makes its hashes `not_read`, never "no candidates".
 */
export async function lookupSignatures(
  selectors: readonly string[],
  topics: readonly string[],
  deps: SourceDeps = {},
): Promise<SignatureLookup> {
  const hashes: Hash[] = [
    ...[...new Set(selectors.map((selector) => selector.toLowerCase()))].map((hash) => ({
      kind: "function" as const,
      hash,
    })),
    ...[...new Set(topics.map((topic) => topic.toLowerCase()))].map((hash) => ({ kind: "event" as const, hash })),
  ]
  const batches: Hash[][] = []
  for (let from = 0; from < hashes.length; from += MAX_HASHES_PER_REQUEST) {
    batches.push(hashes.slice(from, from + MAX_HASHES_PER_REQUEST))
  }
  const answered = await Promise.all(batches.map((batch) => lookupBatch(batch, deps)))
  const lookup: SignatureLookup = { functions: new Map(), events: new Map() }
  for (const answers of answered) {
    for (const [{ kind, hash }, answer] of answers) {
      ;(kind === "function" ? lookup.functions : lookup.events).set(hash, answer)
    }
  }
  return lookup
}
