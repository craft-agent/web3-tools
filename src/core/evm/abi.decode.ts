import { bytesToHex } from "@noble/curves/utils.js"
import { bytesOfHex } from "./abi"
import { decodeCall, decodeLog } from "./abi.codec"
import { knownEvents, knownFunction } from "./abi.known"
import { decodeRevert, ERROR_SELECTOR, PANIC_SELECTOR, type DecodedRevert } from "./abi.revert"
import { canonicalSignature, itemSelector, itemTopic, SELECTOR_BYTES } from "./abi.signature"
import { lookupSignatures, type SignatureAnswer, type SignatureCandidate } from "./abi.signatures"
import type { DecodeContext, Decoding, GuessedItem, RevertDecoding, SignatureStatus } from "./abi.decode.types"
import type { AbiItem } from "./abi.types"
import type { MergedAbiItem } from "./proxy"

export type {
  DecodeContext,
  Decoding,
  GuessedItem,
  NoticeText,
  RevertDecoding,
  SignatureStatus,
} from "./abi.decode.types"

const NOT_NEEDED: SignatureStatus = "not_needed"

function selectorOfData(bytes: Uint8Array): string | null {
  return bytes.length < SELECTOR_BYTES ? null : `0x${bytesToHex(bytes.subarray(0, SELECTOR_BYTES))}`
}

function indexedCount(item: AbiItem): number {
  return item.inputs.filter((param) => param.indexed).length
}

function statusOf(answer: SignatureAnswer | undefined): SignatureStatus {
  return answer?.status === "read" ? "read" : "not_read"
}

function candidateName(candidate: SignatureCandidate): { name: string; signature: string } {
  return { name: candidate.item.name, signature: candidate.signature }
}

/**
 * Decodes calldata: through the verified ABI, then the known standards, then the signature database's candidates.
 * A verified item that matches the selector but whose arguments do not decode is reported so, with no guess.
 * `signatures` says whether the database was needed, and whether it answered.
 */
export async function decodeCalldata(
  data: string,
  ctx: DecodeContext = {},
): Promise<{ decoding: Decoding; signatures: SignatureStatus }> {
  const bytes = bytesOfHex(data) ?? new Uint8Array()
  const selector = selectorOfData(bytes)
  if (selector === null) return { decoding: { source: "unknown", selector }, signatures: NOT_NEEDED }
  const merged = ctx.abi?.find(({ item }) => item.type === "function" && itemSelector(item) === selector)
  if (merged) {
    const { item, origin } = merged
    const decoding: Decoding = {
      source: "verified",
      selector,
      origin,
      name: item.name,
      signature: canonicalSignature(item),
      ...(decodeCall(item, data) ?? { inputs: null }),
      notice: merged.notice,
    }
    return { decoding, signatures: NOT_NEEDED }
  }
  const known = knownFunction(selector)
  const knownCall = known && decodeCall(known, data)
  if (known && knownCall) {
    const decoding: Decoding = {
      source: "known",
      selector,
      name: known.name,
      signature: canonicalSignature(known),
      ...knownCall,
    }
    return { decoding, signatures: NOT_NEEDED }
  }
  const answer = (await lookupSignatures([selector], [], ctx.deps)).functions.get(selector)
  if (answer?.status !== "read") {
    return { decoding: { source: "unknown", selector }, signatures: statusOf(answer) }
  }
  const candidates: GuessedItem[] = []
  let dropped = answer.dropped
  for (const candidate of answer.candidates) {
    const called = decodeCall(candidate.item, data)
    if (called) candidates.push({ ...candidateName(candidate), ...called })
    else dropped++
  }
  const counts = { candidates_dropped: dropped, candidates_omitted: answer.omitted }
  const decoding: Decoding =
    candidates.length > 0
      ? { source: "guessed", selector, candidates, ...counts }
      : { source: "unknown", selector, ...counts }
  return { decoding, signatures: "read" }
}

/** The candidate as an event whose first fields are the indexed ones, as many as the log has topics for; `undefined` when it has fewer fields. */
function withAssumedIndexed(item: AbiItem, count: number): AbiItem | undefined {
  if (count > item.inputs.length) return undefined
  return { ...item, inputs: item.inputs.map((param, index) => ({ ...param, indexed: index < count })) }
}

function decodedEvent(items: readonly MergedAbiItem[], topics: readonly string[], data: string, topic: string) {
  const named = items.filter(({ item }) => item.type === "event" && !item.anonymous && itemTopic(item) === topic)
  const fitting = named.filter(({ item }) => indexedCount(item) === topics.length - 1)
  for (const merged of fitting) {
    const inputs = decodeLog(merged.item, topics, data)
    if (inputs) return { merged, inputs }
  }
  const first = fitting[0] ?? named[0]
  return first && { merged: first, inputs: null }
}

/**
 * Decodes a log: through the verified ABI, then the known standards (told apart by the number of indexed fields the
 * topics imply), then the database's candidates, whose indexed fields are assumed to be the first ones. A verified
 * event that matches the topic but does not decode is reported so, with no guess.
 */
export async function decodeEventLog(
  topics: readonly string[],
  data: string,
  ctx: DecodeContext = {},
): Promise<{ decoding: Decoding; signatures: SignatureStatus }> {
  const topic = (topics[0] ?? "").toLowerCase()
  const verified = decodedEvent(ctx.abi ?? [], topics, data, topic)
  if (verified) {
    const { merged, inputs } = verified
    const decoding: Decoding = {
      source: "verified",
      topic,
      origin: merged.origin,
      name: merged.item.name,
      signature: canonicalSignature(merged.item),
      inputs,
      notice: merged.notice,
    }
    return { decoding, signatures: NOT_NEEDED }
  }
  for (const item of knownEvents(topic)) {
    const inputs = indexedCount(item) === topics.length - 1 ? decodeLog(item, topics, data) : undefined
    if (inputs) {
      const decoding: Decoding = {
        source: "known",
        topic,
        name: item.name,
        signature: canonicalSignature(item),
        inputs,
      }
      return { decoding, signatures: NOT_NEEDED }
    }
  }
  const answer = (await lookupSignatures([], [topic], ctx.deps)).events.get(topic)
  if (answer?.status !== "read") {
    return { decoding: { source: "unknown", topic }, signatures: statusOf(answer) }
  }
  const candidates: GuessedItem[] = []
  let dropped = answer.dropped
  for (const candidate of answer.candidates) {
    const item = withAssumedIndexed(candidate.item, topics.length - 1)
    const inputs = item && decodeLog(item, topics, data)
    if (inputs) candidates.push({ ...candidateName(candidate), inputs, indexed_assumed: true })
    else dropped++
  }
  const counts = { candidates_dropped: dropped, candidates_omitted: answer.omitted }
  const decoding: Decoding =
    candidates.length > 0
      ? { source: "guessed", topic, candidates, ...counts }
      : { source: "unknown", topic, ...counts }
  return { decoding, signatures: "read" }
}

function customOf(decoded: Extract<DecodedRevert, { kind: "custom" }>, merged?: MergedAbiItem): RevertDecoding {
  return {
    source: "verified",
    kind: "custom",
    selector: decoded.selector,
    name: decoded.name,
    signature: decoded.signature,
    args: decoded.args,
    ...(merged ? { origin: merged.origin, notice: merged.notice } : {}),
  }
}

function builtIn(decoded: DecodedRevert | undefined, selector: string | null): RevertDecoding | undefined {
  if (decoded?.kind === "empty") return { source: "known", kind: "empty", selector }
  if (decoded?.kind === "error") {
    return {
      source: "known",
      kind: "error",
      selector,
      message: decoded.message,
      ...(decoded.invalid_utf8 ? { invalid_utf8: true as const } : {}),
      ...(decoded.truncated_from === undefined ? {} : { truncated_from: decoded.truncated_from }),
    }
  }
  if (decoded?.kind === "panic") {
    return { source: "known", kind: "panic", selector, code: decoded.code, meaning: decoded.meaning }
  }
  if (selector === ERROR_SELECTOR) return { source: "known", kind: "error", selector, message: null }
  if (selector === PANIC_SELECTOR) return { source: "known", kind: "panic", selector, code: null, meaning: null }
  return undefined
}

/**
 * Decodes revert data: `Error(string)`, `Panic(uint256)`, then a custom error of the verified ABI, then the
 * database's candidates read as errors. A verified error that matches the selector but does not decode is reported
 * so, with no guess; unknown data comes back with its selector and its data (cut at 1024 bytes).
 */
export async function decodeRevertData(
  data: string,
  ctx: DecodeContext = {},
): Promise<{ decoding: RevertDecoding; signatures: SignatureStatus }> {
  const bytes = bytesOfHex(data) ?? new Uint8Array()
  const selector = selectorOfData(bytes)
  const errors = (ctx.abi ?? []).filter(({ item }) => item.type === "error")
  const decoded = decodeRevert(
    data,
    errors.map(({ item }) => item),
  )
  const standard = builtIn(decoded, selector)
  if (standard) return { decoding: standard, signatures: NOT_NEEDED }
  const merged = errors.find(({ item }) => itemSelector(item) === selector)
  if (decoded?.kind === "custom") return { decoding: customOf(decoded, merged), signatures: NOT_NEEDED }
  if (merged) {
    const { item, origin } = merged
    const decoding: RevertDecoding = {
      source: "verified",
      kind: "custom",
      selector,
      name: item.name,
      signature: canonicalSignature(item),
      origin,
      notice: merged.notice,
      args: null,
    }
    return { decoding, signatures: NOT_NEEDED }
  }
  const unknown: RevertDecoding = {
    source: "unknown",
    kind: "unknown",
    selector,
    ...(decoded?.kind === "unknown" ? { data: decoded.data } : {}),
    ...(decoded?.kind === "unknown" && decoded.truncated_from !== undefined
      ? { truncated_from: decoded.truncated_from }
      : {}),
  }
  if (selector === null) return { decoding: unknown, signatures: NOT_NEEDED }
  const answer = (await lookupSignatures([selector], [], ctx.deps)).functions.get(selector)
  if (answer?.status !== "read") return { decoding: unknown, signatures: statusOf(answer) }
  const candidates: NonNullable<RevertDecoding["candidates"]> = []
  let dropped = answer.dropped
  for (const candidate of answer.candidates) {
    const guess = decodeRevert(data, [{ ...candidate.item, type: "error" }])
    if (guess?.kind === "custom") candidates.push({ ...candidateName(candidate), args: guess.args })
    else dropped++
  }
  const counts = { candidates_dropped: dropped, candidates_omitted: answer.omitted }
  const decoding: RevertDecoding =
    candidates.length > 0
      ? { source: "guessed", kind: "custom", selector, candidates, ...counts }
      : { ...unknown, ...counts }
  return { decoding, signatures: "read" }
}
