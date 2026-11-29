import type { z } from "zod"
import { evmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { word } from "./abi"
import { atBlock, resolveBlock, type BlockArg, type PinnedBlock } from "./block"
import { resolveContractAbi } from "./proxy"
import { decodeVariable } from "./read.storage.decode"
import { storageLayoutOf, type LayoutVariable, type StorageLayout } from "./read.storage.layout"
import type { storageSchema } from "./read.storage.schema"
import { parseSlot } from "./read.storage.slot"
import { required, resolveSubject } from "./read.subject"
import { LATEST_BLOCK, storageAt } from "./reads"

/** What `storage` takes: the chain, the contract (an address or an ENS name), the slot and the block. */
export type StorageArgs = { chain?: string; address?: string; slot?: string; block?: BlockArg }

type StorageResult = z.output<typeof storageSchema>

/** The most variables of a layout that are listed. */
const MAX_VARIABLES = 80

/** The most names a refusal lists. */
const MAX_NAMES = 10

function listed({ variables }: StorageLayout): NonNullable<StorageResult["layout"]>["variables"] {
  return variables.slice(0, MAX_VARIABLES).map(({ name, type, slot, offset }) => ({
    name,
    type,
    slot: slot.toString(),
    offset,
  }))
}

function variableNamed(layout: StorageLayout, name: string): LayoutVariable {
  const matches = layout.variables.filter((variable) => variable.name === name)
  const [match] = matches
  if (matches.length === 1 && match) return match
  if (match) {
    const places = matches.map(({ slot, offset }) => `slot ${slot} offset ${offset}`).join(", ")
    throw new ToolError(
      "invalid_argument",
      `The layout has ${matches.length} variables named "${name}" (${places}); pass \`slot\` as a number or 0x hex.`,
    )
  }
  const names = layout.variables.slice(0, MAX_NAMES).map((variable) => variable.name)
  const more = layout.variables.length > MAX_NAMES ? ", ..." : ""
  throw new ToolError(
    "invalid_argument",
    `The storage layout has no variable named "${name}"; its variables start with: ${names.join(", ")}${more}. Omit \`slot\` to list them all.`,
  )
}

/**
 * One word of a contract's storage at one block, or its layout. `slot` is a decimal number, `0x` hex of at most 32
 * bytes, a named proxy slot (`eip1967.implementation`, `eip1967.admin`, `eip1967.beacon`, `zos.implementation`,
 * `zos.admin`), or the name of a variable of the verified storage layout (the implementation's for a proxy); a
 * number, hex or named slot reads the word and nothing more. A variable is decoded by its type, a `string` or
 * `bytes` value of any length (cut at 1024 bytes); a mapping, an array's elements and a struct are returned as the
 * raw word with a note. Without `slot` the layout is listed, or `layout: null` says why there is none; a variable
 * name without a layout is `invalid_argument` saying why.
 */
export async function readStorage(args: StorageArgs, ctx: ToolContext, deps: RpcDeps): Promise<StorageResult> {
  const chain = evmChain(required(args.chain, "chain", "storage"))
  const options = { ...deps, signal: ctx.signal }
  const ref = args.slot === undefined ? undefined : parseSlot(args.slot)
  const { address, ens } = await resolveSubject(required(args.address, "address", "storage"), chain, options)
  const client = evmClient(chain, options)
  const pinned: PinnedBlock = await resolveBlock(client, args.block ?? LATEST_BLOCK)
  const head = { chain: chain.key, address, ens, block: { number: String(pinned.number), hash: pinned.hash } }
  const read = (slot: bigint) => atBlock(client, pinned, () => storageAt(client, address, slot, pinned.tag))
  if (ref?.kind === "position") {
    return {
      ...head,
      slot: `0x${word(ref.position)}`,
      raw: await read(ref.position),
      variable: null,
      value: null,
      note: null,
    }
  }
  const outcome = storageLayoutOf(await resolveContractAbi(chain, client, address, pinned, options))
  if (ref === undefined) {
    const layout = outcome.layout
    return {
      ...head,
      slot: null,
      raw: null,
      variable: null,
      value: null,
      note: layout === null ? outcome.why : null,
      layout:
        layout === null
          ? null
          : {
              origin: outcome.origin,
              variables: listed(layout),
              variables_omitted: Math.max(layout.variables.length - MAX_VARIABLES, 0),
            },
    }
  }
  if (outcome.layout === null) {
    throw new ToolError(
      "invalid_argument",
      `Cannot place the variable "${ref.name}": ${outcome.why}. Pass \`slot\` as a number or 0x hex.`,
    )
  }
  const variable = variableNamed(outcome.layout, ref.name)
  const raw = await read(variable.slot)
  const decoded = await decodeVariable(variable, BigInt(raw), read)
  const { name, type, offset } = variable
  return {
    ...head,
    slot: `0x${word(variable.slot)}`,
    raw,
    variable: { name, type, offset },
    ...decoded,
  }
}
