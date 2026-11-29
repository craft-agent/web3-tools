import { z } from "zod"
import { evmChain, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { bytesOfHex } from "./abi"
import { decodeRawTransaction, MAX_DECODE_BYTES, type RawTransactionInfo } from "./abi.codec"
import { decodeCalldata, decodeEventLog, decodeRevertData, type DecodeContext } from "./abi.decode"
import type { SourceDeps, VerifiedLookup } from "./abi.sources.types"
import { blockArgSchema, HASH_PATTERN, resolveBlock, type BlockArg, type PinnedBlock } from "./block"
import { parseEvmAddress } from "./address"
import { isEnsName, resolveEnsName } from "./ens"
import { resolveContractAbi, type ResolvedAbi } from "./proxy"
import type { decodeSchema } from "./read.decode.schema"
import { LATEST_BLOCK } from "./reads"

/** What `decode` can take the bytes for. */
export const DECODE_KINDS = ["call", "log", "transaction", "error"] as const

/** What `decode` takes: every field is optional until the method needs it. */
export type DecodeArgs = {
  data?: string
  topics?: string[]
  to?: string
  chain?: string
  block?: BlockArg
  as?: (typeof DECODE_KINDS)[number]
}

/** The fields of `decode`'s input, which `web3_evm_read` adds to its own. */
export const decodeInput = {
  data: z
    .string()
    .optional()
    .describe("decode only: the bytes to decode, 0x hex: calldata, a log's data, revert data or a raw transaction."),
  topics: z
    .array(z.string())
    .min(1)
    .max(4)
    .optional()
    .describe("decode only: a log's topics, each 0x and 64 hex digits, the event's first; with `as` log."),
  to: z
    .string()
    .optional()
    .describe("decode only: the contract whose ABI decodes the data, as an address or an ENS name; needs `chain`."),
  block: blockArgSchema
    .optional()
    .describe("decode only: the block the contract's proxy slots are read at; default latest."),
  as: z
    .enum(DECODE_KINDS)
    .optional()
    .describe(
      "decode only: what the bytes are; default log with `topics`, transaction for a raw transaction, else call.",
    ),
}

type DecodeResult = z.output<typeof decodeSchema>

const TYPED_TRANSACTION_TYPES = [0x01, 0x02, 0x03, 0x04]
const RLP_LIST_MIN = 0xc0

/** What an EIP-7702 authorization does, said wherever one is shown. */
export const AUTHORIZATION_WARNING =
  "Signing an authorization sets the code of the signer's account to a delegation to the delegate: that address's code then runs as the account, with its funds and permissions."

function refuse(problem: string): ToolError {
  return new ToolError("invalid_argument", `Method "decode" ${problem}`)
}

/** A cheap filter before parsing: a typed transaction starts with 0x01 to 0x04 and a legacy one with an RLP list (0xc0 or more). */
function mayBeTransaction(bytes: Uint8Array): boolean {
  const first = bytes[0] ?? 0
  return TYPED_TRANSACTION_TYPES.includes(first) || first >= RLP_LIST_MIN
}

function dataOf(args: DecodeArgs): { hex: string; bytes: Uint8Array } {
  if (args.data === undefined) throw refuse("needs `data`.")
  const bytes = bytesOfHex(args.data)
  if (!bytes) throw refuse("takes `data` as 0x and whole bytes of hex digits.")
  if (bytes.length > MAX_DECODE_BYTES) throw refuse(`takes at most ${MAX_DECODE_BYTES} bytes of \`data\`.`)
  return { hex: args.data.toLowerCase(), bytes }
}

function topicsOf(args: DecodeArgs): string[] | undefined {
  args.topics?.forEach((topic, index) => {
    if (!HASH_PATTERN.test(topic)) throw refuse(`takes \`topics[${index}]\` as 0x and 64 hex digits.`)
  })
  return args.topics?.map((topic) => topic.toLowerCase())
}

/** What the bytes are taken for: `as`, else a log with `topics`, a transaction when they parse as one, else a call. */
function kindOf(
  args: DecodeArgs,
  bytes: Uint8Array,
  hex: string,
): { kind: DecodeArgs["as"] & string; tx?: RawTransactionInfo } {
  if (args.as === "transaction") {
    const tx = decodeRawTransaction(hex)
    if (!tx) throw refuse("could not read `data` as a raw transaction (legacy, or type 1 to 4).")
    return { kind: "transaction", tx }
  }
  if (args.as !== undefined) return { kind: args.as }
  if (args.topics !== undefined) return { kind: "log" }
  const tx = mayBeTransaction(bytes) ? decodeRawTransaction(hex) : undefined
  return tx ? { kind: "transaction", tx } : { kind: "call" }
}

function checkFields(args: DecodeArgs, kind: string): void {
  if (args.topics !== undefined && kind !== "log") throw refuse("takes `topics` only with `as` log.")
  if (kind === "log" && args.topics === undefined) throw refuse("needs `topics` for a log.")
  if (kind === "transaction") {
    if (args.to !== undefined) throw refuse("takes the contract from a raw transaction: leave `to` out.")
    if (args.block !== undefined && args.chain === undefined) throw refuse("takes `block` only with `chain`.")
    return
  }
  if (args.to !== undefined && args.chain === undefined) throw refuse("needs `chain` with `to`.")
  if (args.to === undefined && args.chain !== undefined)
    throw refuse("takes `chain` only with `to`, or for a raw transaction.")
  if (args.to === undefined && args.block !== undefined) throw refuse("takes `block` only with `to`.")
}

/** What a lookup said, without its ABI and layout: whether it verified, who did and what failed. */
export function lookupSummary(lookup: VerifiedLookup): NonNullable<DecodeResult["abi"]>["contract"] {
  if (lookup.status === "verified") {
    const { source, name, compiler, match, abi_items_dropped } = lookup
    return { status: "verified", source, name, compiler, match, abi_items_dropped }
  }
  if (lookup.status === "unverified")
    return { status: "unverified", checked: lookup.checked, unchecked: lookup.unchecked }
  return { status: "not_read", failures: lookup.failures }
}

export function resolvedAbiSummary({ contract, implementation }: ResolvedAbi): NonNullable<DecodeResult["abi"]> {
  return { contract: lookupSummary(contract), implementation: implementation ? lookupSummary(implementation) : null }
}

/** What reading the contract's ABI at one block gave. */
type Target = {
  chain: EvmChain
  pinned: PinnedBlock
  address: string
  ens: string | null
  resolved: ResolvedAbi
}

async function readTarget(
  chain: EvmChain,
  client: JsonRpcClient,
  to: { address: string; ens: string | null },
  block: BlockArg | undefined,
  deps: SourceDeps,
): Promise<Target> {
  const pinned = await resolveBlock(client, block ?? LATEST_BLOCK)
  return { chain, pinned, ...to, resolved: await resolveContractAbi(chain, client, to.address, pinned, deps) }
}

function targetFields(target: Target | undefined): Pick<DecodeResult, "chain" | "block" | "to" | "abi" | "proxy"> {
  if (!target) return { chain: null, block: null, to: null, abi: null, proxy: null }
  const { chain, pinned, address, ens, resolved } = target
  return {
    chain: chain.key,
    block: { number: String(pinned.number), hash: pinned.hash },
    to: { address, ens },
    abi: resolvedAbiSummary(resolved),
    proxy: resolved.proxy,
  }
}

async function targetOf(args: DecodeArgs, deps: RpcDeps, ctx: ToolContext): Promise<Target | undefined> {
  if (args.to === undefined || args.chain === undefined) return undefined
  const chain = evmChain(args.chain)
  const options = { ...deps, signal: ctx.signal }
  const to = isEnsName(args.to)
    ? await resolveEnsName(args.to, chain, options).then(({ name, address }) => ({ address, ens: name }))
    : { address: parseEvmAddress(args.to), ens: null }
  return readTarget(chain, evmClient(chain, options), to, args.block, options)
}

function decimal(value: bigint | null): string | null {
  return value === null ? null : value.toString()
}

async function transactionResult(
  tx: RawTransactionInfo,
  args: DecodeArgs,
  deps: RpcDeps,
  ctx: ToolContext,
): Promise<DecodeResult> {
  const options = { ...deps, signal: ctx.signal }
  const chain = args.chain === undefined ? undefined : evmChain(args.chain)
  const usesAbi = chain !== undefined && tx.to !== null && tx.chainId === BigInt(chain.chainId)
  const target = usesAbi
    ? await readTarget(chain, evmClient(chain, options), { address: tx.to as string, ens: null }, args.block, options)
    : undefined
  const hasCall = tx.to !== null && tx.data !== "0x"
  const called = hasCall ? await decodeCalldata(tx.data, { abi: target?.resolved.abi, deps: options }) : undefined
  const transaction = {
    type: tx.type,
    chain_id: decimal(tx.chainId),
    nonce: tx.nonce.toString(),
    to: tx.to,
    value: tx.value.toString(),
    gas_limit: tx.gasLimit.toString(),
    gas_price: decimal(tx.gasPrice),
    max_fee_per_gas: decimal(tx.maxFeePerGas),
    max_priority_fee_per_gas: decimal(tx.maxPriorityFeePerGas),
    data_bytes: (tx.data.length - 2) / 2,
    call: called?.decoding ?? null,
    ...(tx.authorizations
      ? {
          authorizations: tx.authorizations.map(({ chainId, delegate, nonce }) => ({
            chain_id: chainId.toString(),
            delegate,
            nonce: nonce.toString(),
            warning: AUTHORIZATION_WARNING,
          })),
        }
      : {}),
    signed: tx.signed,
    from: tx.from,
  }
  return { kind: "transaction", ...targetFields(target), transaction, signatures: called?.signatures ?? "not_needed" }
}

/**
 * Decodes `data` as a call, a log, revert data or a raw transaction. The ABI comes from the verified sources for `to`
 * (and the implementation behind it, when `to` is a proxy at `block`), then the known standards, then Sourcify's
 * signature database; a name from the database is a guess and says so. A call that reads a chain reads it at one block.
 * A field that does not go with what the bytes are is `invalid_argument`.
 */
export async function readDecode(args: DecodeArgs, ctx: ToolContext, deps: RpcDeps): Promise<DecodeResult> {
  const { hex, bytes } = dataOf(args)
  const topics = topicsOf(args)
  const { kind, tx } = kindOf(args, bytes, hex)
  checkFields(args, kind)
  if (tx) return transactionResult(tx, args, deps, ctx)
  const target = await targetOf(args, deps, ctx)
  const decodeCtx: DecodeContext = { abi: target?.resolved.abi, deps: { ...deps, signal: ctx.signal } }
  const fields = targetFields(target)
  if (kind === "log") {
    const { decoding, signatures } = await decodeEventLog(topics as string[], hex, decodeCtx)
    return { kind, ...fields, log: decoding, signatures }
  }
  if (kind === "error") {
    const { decoding, signatures } = await decodeRevertData(hex, decodeCtx)
    return { kind, ...fields, error: decoding, signatures }
  }
  const { decoding, signatures } = await decodeCalldata(hex, decodeCtx)
  return { kind: "call", ...fields, call: decoding, signatures }
}
