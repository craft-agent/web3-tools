import { bytesToHex, hexToBytes } from "@noble/curves/utils.js"
import { Transaction } from "micro-eth-signer"
import { createContract, Decoder } from "micro-eth-signer/abi.js"
import { ToolError } from "../errors"
import { bytesOfHex, WORD_BYTES } from "./abi"
import { parseEvmAddress } from "./address"
import { coerceArgs } from "./abi.args"
import { cutHex, hashedValue, toDecodedValues } from "./abi.json"
import { canonicalSignature, isHashedWhenIndexed, itemSelector, itemTopic, SELECTOR_BYTES } from "./abi.signature"
import type { AbiItem, AbiParam, DecodedCall, DecodedValue } from "./abi.types"

export { MAX_VALUE_BYTES } from "./abi.json"

/** Data longer than this many bytes is not decoded: it reads as undecodable, so no input makes a decode run long. */
export const MAX_DECODE_BYTES = 128 * 1024

/** The address the library's `Decoder` files the one function of a lenient read under; it is never a real contract. */
const LENIENT_CONTRACT = `0x${"0".repeat(40)}`

/** What the library's contract wrapper gives for one function: the arguments in and out as one value or a list. */
type ArgsCoder = {
  encodeInput(value: unknown): Uint8Array
  decodeOutput(bytes: Uint8Array): unknown
}

/**
 * `param` without the names and marks the library would turn into objects, so its values read as plain lists, and a
 * `string` as `bytes`, which the ABI encodes alike: text that is not UTF-8 is then data for the caller to name, not
 * a failure of the whole decode.
 */
function bare(param: AbiParam): AbiParam {
  const type = param.type.startsWith("string") ? `bytes${param.type.slice("string".length)}` : param.type
  return { type, ...(param.components ? { components: param.components.map(bare) } : {}) }
}

/**
 * The library's coder for `params`: a function `f` whose inputs and outputs are `params`, so that its output
 * decoder reads any list of parameters. This is the one place the library's shapes are used.
 */
function coderFor(params: readonly AbiParam[]): ArgsCoder {
  const list = params.map(bare)
  const contract = createContract([{ type: "function", name: "f", inputs: list, outputs: list }] as never)
  return (contract as unknown as Record<string, ArgsCoder>).f
}

/**
 * The values of `params` in `bytes` (the data after a selector, a log's data or a result), as JSON. `undefined` when
 * `bytes` is not an encoding of exactly `params`: too short, an offset or length outside it, a padding that is not
 * zero, a boolean that is not 0 or 1, left-over bytes. Never throws, and `bytes` over `MAX_DECODE_BYTES` is `undefined`.
 */
export function decodeParams(params: readonly AbiParam[], bytes: Uint8Array): DecodedValue[] | undefined {
  if (bytes.length > MAX_DECODE_BYTES) return undefined
  if (params.length === 0) return bytes.length === 0 ? [] : undefined
  let raw: unknown
  try {
    raw = coderFor(params).decodeOutput(bytes)
  } catch {
    return undefined
  }
  const raws = params.length === 1 ? [raw] : raw
  return Array.isArray(raws) ? toDecodedValues(params, raws as unknown[]) : undefined
}

/**
 * The calldata of calling `item` (a function or an error) with `args`: its selector and the arguments, as `0x` hex.
 * An argument that is wrong is `invalid_argument` naming its path and the type it needs (see `coerceArgs`).
 */
export function encodeCall(item: AbiItem, args: unknown[]): string {
  if (item.type === "event") {
    throw new ToolError("invalid_argument", `${canonicalSignature(item)} is an event, which is not called.`)
  }
  const values = coerceArgs(item.inputs, args)
  let body: Uint8Array = new Uint8Array()
  if (item.inputs.length > 0) {
    try {
      body = coderFor(item.inputs)
        .encodeInput(values.length === 1 ? values[0] : values)
        .subarray(SELECTOR_BYTES)
    } catch (error) {
      const reason = error instanceof Error ? error.message : "it is not valid"
      throw new ToolError("invalid_argument", `Cannot encode the arguments of ${canonicalSignature(item)}: ${reason}.`)
    }
  }
  return `${itemSelector(item)}${bytesToHex(body)}`
}

/**
 * The values of `params` at the start of `body`, which may be followed by bytes that are not arguments, and those
 * bytes. The library reads leniently; the length of what it read is not given, so the values are encoded again and
 * accepted only when that encoding is exactly the start of `body`. `undefined` when `body` does not start with an
 * encoding of `params`, however it is cut.
 */
function decodeWithTrailing(
  params: readonly AbiParam[],
  body: Uint8Array,
): { values: DecodedValue[]; trailing: Uint8Array } | undefined {
  if (body.length > MAX_DECODE_BYTES) return undefined
  if (params.length === 0) return { values: [], trailing: body }
  try {
    const list = params.map(bare)
    const decoder = new Decoder()
    decoder.add(LENIENT_CONTRACT, [{ type: "function", name: "f", inputs: list }] as never)
    const selector = itemSelector({ type: "function", name: "f", inputs: list })
    const data = new Uint8Array([...hexToBytes(selector.slice(2)), ...body])
    const read = decoder.decode(LENIENT_CONTRACT, data, { allowUnreadBytes: true } as never) as { value?: unknown }
    const raws = params.length === 1 ? [read.value] : read.value
    if (!Array.isArray(raws)) return undefined
    const encoded = coderFor(params)
      .encodeInput(params.length === 1 ? read.value : raws)
      .subarray(SELECTOR_BYTES)
    if (bytesToHex(encoded) !== bytesToHex(body.subarray(0, encoded.length))) return undefined
    const values = toDecodedValues(params, raws as unknown[])
    return values && { values, trailing: body.subarray(encoded.length) }
  } catch {
    return undefined
  }
}

/**
 * The arguments of a call of `item` that `data` carries. When they do not decode strictly, bytes after the encoded
 * arguments are allowed (an ERC-2771 sender, an ERC-8021 attribution suffix) and come back as `trailing`, the data
 * cut at `MAX_VALUE_BYTES`. `undefined` when `data` is not calldata of `item`: another selector, or a body that
 * does not decode even so.
 */
export function decodeCall(item: AbiItem, data: string): DecodedCall | undefined {
  const bytes = bytesOfHex(data)
  if (
    !bytes ||
    bytes.length < SELECTOR_BYTES ||
    `0x${bytesToHex(bytes.subarray(0, SELECTOR_BYTES))}` !== itemSelector(item)
  ) {
    return undefined
  }
  const body = bytes.subarray(SELECTOR_BYTES)
  const strict = decodeParams(item.inputs, body)
  if (strict) return { inputs: strict }
  const lenient = decodeWithTrailing(item.inputs, body)
  if (!lenient || lenient.trailing.length === 0) return undefined
  const { hex, cutFrom } = cutHex(lenient.trailing)
  const trailing = {
    length: lenient.trailing.length,
    data: hex,
    ...(cutFrom === undefined ? {} : { truncated_from: cutFrom }),
  }
  return { inputs: lenient.values, trailing }
}

/** The values a call of `item` returned in `data`; `undefined` when they do not decode as its outputs. */
export function decodeResult(item: AbiItem, data: string): DecodedValue[] | undefined {
  const bytes = bytesOfHex(data)
  return bytes ? decodeParams(item.outputs ?? [], bytes) : undefined
}

/** A raw transaction as plain values: what it asks of the chain, never its signature. */
export type RawTransactionInfo = {
  type: "legacy" | "eip2930" | "eip1559" | "eip4844" | "eip7702"
  /** `null` for a legacy transaction without replay protection. */
  chainId: bigint | null
  nonce: bigint
  /** `null` when the transaction creates a contract. */
  to: string | null
  value: bigint
  gasLimit: bigint
  gasPrice: bigint | null
  maxFeePerGas: bigint | null
  maxPriorityFeePerGas: bigint | null
  /** `0x` hex. */
  data: string
  /** The delegations an EIP-7702 transaction sets, `null` for any other type. */
  authorizations: { chainId: bigint; delegate: string; nonce: bigint }[] | null
  signed: boolean
  /** The sender recovered from the signature; `null` when unsigned or when the signature recovers none. */
  from: string | null
}

const BARE_ADDRESS = "0x"

function bigintOrNull(value: unknown): bigint | null {
  return typeof value === "bigint" ? value : null
}

function senderOf(transaction: ReturnType<typeof Transaction.fromHex>): string | null {
  if (!transaction.isSigned) return null
  try {
    return parseEvmAddress(transaction.recoverSender().address.toLowerCase())
  } catch {
    return null
  }
}

function authorizationsOf(raw: Record<string, unknown>): RawTransactionInfo["authorizations"] {
  if (!Array.isArray(raw.authorizationList)) return null
  return (raw.authorizationList as Record<string, unknown>[]).map((entry) => ({
    chainId: entry.chainId as bigint,
    delegate: parseEvmAddress(String(entry.address).toLowerCase()),
    nonce: entry.nonce as bigint,
  }))
}

/**
 * The raw transaction `hex` (a legacy RLP one or a typed one, 0x01 to 0x04) as plain values, with its sender when
 * it is signed; the signature is read to recover the sender and not returned. `undefined` when `hex` is no
 * transaction. The library's strict limits (a nonce, a fee) are off: a transaction on the wire is whatever it is.
 */
export function decodeRawTransaction(hex: string): RawTransactionInfo | undefined {
  try {
    const transaction = Transaction.fromHex(hex)
    const raw = transaction.raw as unknown as Record<string, unknown>
    return {
      type: transaction.type,
      chainId: bigintOrNull(raw.chainId),
      nonce: raw.nonce as bigint,
      to: raw.to === BARE_ADDRESS ? null : parseEvmAddress(String(raw.to).toLowerCase()),
      value: raw.value as bigint,
      gasLimit: raw.gasLimit as bigint,
      gasPrice: bigintOrNull(raw.gasPrice),
      maxFeePerGas: bigintOrNull(raw.maxFeePerGas),
      maxPriorityFeePerGas: bigintOrNull(raw.maxPriorityFeePerGas),
      data: String(raw.data),
      authorizations: authorizationsOf(raw),
      signed: transaction.isSigned,
      from: senderOf(transaction),
    }
  } catch {
    return undefined
  }
}

function topicBytes(topic: string | undefined): Uint8Array | undefined {
  const bytes = bytesOfHex(topic)
  return bytes?.length === WORD_BYTES ? bytes : undefined
}

/**
 * The fields of the event `item` that a log holds, in the item's order. An indexed `string`, `bytes`, array or
 * tuple is only a hash in the log, so it comes back as that topic with `hashed: true`. `undefined` when the log is
 * not one of `item` (its first topic, the number of topics) or its data does not decode.
 */
export function decodeLog(item: AbiItem, topics: readonly string[], data: string): DecodedValue[] | undefined {
  const bytes = bytesOfHex(data)
  if (item.type !== "event" || !bytes) return undefined
  const first = item.anonymous ? 0 : 1
  if (!item.anonymous && topics[0]?.toLowerCase() !== itemTopic(item)) return undefined
  const indexed = item.inputs.filter((param) => param.indexed)
  if (topics.length - first !== indexed.length) return undefined
  const plain = decodeParams(
    item.inputs.filter((param) => !param.indexed),
    bytes,
  )
  if (!plain) return undefined
  const decoded: DecodedValue[] = []
  let plainIndex = 0
  let topicIndex = first
  for (const param of item.inputs) {
    if (!param.indexed) {
      decoded.push(plain[plainIndex++] as DecodedValue)
      continue
    }
    const topic = topics[topicIndex++]
    const word = topicBytes(topic)
    const value =
      word &&
      (isHashedWhenIndexed(param) ? hashedValue(param, `0x${bytesToHex(word)}`) : decodeParams([param], word)?.[0])
    if (!value) return undefined
    decoded.push(value)
  }
  return decoded
}
