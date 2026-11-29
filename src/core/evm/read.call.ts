import type { z } from "zod"
import { parseAmount } from "../amount"
import { evmChain, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { bytesOfHex } from "./abi"
import { decodeResult, encodeCall } from "./abi.codec"
import { cutHex } from "./abi.json"
import { canonicalSignature } from "./abi.signature"
import { decodeRevertData } from "./abi.decode"
import type { AbiItem } from "./abi.types"
import { parseEvmAddress } from "./address"
import { atBlock, resolveBlock, type BlockArg } from "./block"
import { resolveContractAbi, type ResolvedAbi } from "./proxy"
import { functionFromAbi, functionFromSignature } from "./read.call.function"
import type { callSchema } from "./read.call.schema"
import { nativeText } from "./read.format"
import { required, resolveSubject } from "./read.subject"
import { callParams, isRevert, LATEST_BLOCK } from "./reads"

/** What `call` takes: the chain, the contract, the function (a signature or a name), its arguments, and the simulation's sender, value and block. */
export type CallArgs = {
  chain?: string
  address?: string
  function?: string
  args?: unknown[]
  from?: string
  value?: string
  block?: BlockArg
}

type CallResult = z.output<typeof callSchema>

/** What the node said to a simulated call: the data it returned, or that it reverted, with what it gave. */
type Simulation = { reverted: false; data: string } | { reverted: true; data: string | null }

/** A native value of 0, which `parseAmount` refuses as an amount. */
const ZERO_VALUE = /^0(?:\.0+)?$/

/** `text`, an amount of the chain's native coin as a decimal string, in wei; one with more decimals than the coin has is `invalid_argument`. */
function valueOf(text: string, chain: EvmChain): bigint {
  return ZERO_VALUE.test(text) ? 0n : parseAmount(text, chain.native.decimals, "value")
}

async function simulate(
  client: JsonRpcClient,
  call: { from?: string; to: string; value?: bigint; data: string },
  block: string,
): Promise<Simulation> {
  try {
    const data = await client.call<unknown>("eth_call", [callParams(call), block])
    if (bytesOfHex(data) === undefined) {
      throw new ToolError("upstream_error", `${client.name} answered eth_call with something that is not data.`)
    }
    return { reverted: false, data: (data as string).toLowerCase() }
  } catch (error) {
    if (!isRevert(error)) throw error
    const data = error.rpc.data
    return {
      reverted: true,
      data: typeof data === "string" && bytesOfHex(data) !== undefined ? data.toLowerCase() : null,
    }
  }
}

/** The answer of a call that returned: decoded with the outputs `item` declares, or as the bytes it was, with a note when they do not decode. */
function returned(
  item: AbiItem,
  data: string,
): Pick<CallResult, "returns" | "returns_raw" | "truncated_from" | "note"> {
  const outputs = item.outputs ?? []
  const decoded = outputs.length > 0 ? decodeResult(item, data) : undefined
  if (decoded) return { returns: decoded, returns_raw: null, note: null }
  const { hex, cutFrom } = cutHex(bytesOfHex(data) ?? new Uint8Array())
  const types = outputs.map((output) => output.type).join(",")
  const note =
    outputs.length === 0
      ? null
      : data === "0x"
        ? `The call answered nothing, where the function declares (${types}) as its outputs.`
        : `The answer does not decode as the declared outputs (${types}).`
  return { returns: null, returns_raw: hex, ...(cutFrom === undefined ? {} : { truncated_from: cutFrom }), note }
}

/**
 * Simulates one call of a contract with `eth_call` at one block: it never signs or sends anything, so a write
 * function's answer says what it would do at that block, not what a transaction would do later. `function` is a
 * signature (anything with `(`, taken as given) or the name of a function of the verified ABI (the implementation's
 * merged in for a proxy), whose overload is chosen by the number of `args`. `value` is an amount of the chain's
 * native coin, never more precise than it. A call that returns is decoded with the declared outputs, else given as raw
 * bytes; one that reverts has its data decoded (`Error(string)`, `Panic`, a custom error of the verified ABI).
 */
export async function readCall(args: CallArgs, ctx: ToolContext, deps: RpcDeps): Promise<CallResult> {
  const chain = evmChain(required(args.chain, "chain", "call"))
  const text = required(args.function, "function", "call")
  const values = args.args ?? []
  const options = { ...deps, signal: ctx.signal }
  const from = args.from === undefined ? undefined : parseEvmAddress(args.from)
  const value = args.value === undefined ? undefined : valueOf(args.value, chain)
  const given = text.includes("(") ? functionFromSignature(text) : undefined
  const calldata = given && encodeCall(given, values)
  const { address, ens } = await resolveSubject(required(args.address, "address", "call"), chain, options)
  const client = evmClient(chain, options)
  const pinned = await resolveBlock(client, args.block ?? LATEST_BLOCK)
  let resolved: ResolvedAbi | undefined
  if (!given) resolved = await resolveContractAbi(chain, client, address, pinned, options)
  const item = given ?? functionFromAbi(text, values.length, resolved as ResolvedAbi)
  const data = calldata ?? encodeCall(item, values)
  const outcome = await atBlock(client, pinned, () => simulate(client, { from, to: address, value, data }, pinned.tag))
  const base = {
    chain: chain.key,
    address,
    ens,
    block: { number: String(pinned.number), hash: pinned.hash },
    function: canonicalSignature(item),
    abi: given ? ("given" as const) : ("verified" as const),
    mutability: item.stateMutability ?? null,
    from: from ?? null,
    value: value === undefined ? null : nativeText(chain, value),
  }
  if (!outcome.reverted) {
    return { ...base, status: "success", ...returned(item, outcome.data), revert: null, signatures: "not_needed" }
  }
  if (outcome.data === null) {
    return {
      ...base,
      status: "reverted",
      returns: null,
      returns_raw: null,
      revert: null,
      signatures: "not_needed",
      note: "The node reverted the call and gave no revert data.",
    }
  }
  resolved ??= await resolveContractAbi(chain, client, address, pinned, options)
  const { decoding, signatures } = await decodeRevertData(outcome.data, { abi: resolved.abi, deps: options })
  return { ...base, status: "reverted", returns: null, returns_raw: null, revert: decoding, signatures, note: null }
}
