import { isPlainObject } from "../rpc/mask"
import { elementaryType, isIdentifier, MAX_NESTING, MUTABILITIES, splitArray } from "./abi.signature"
import type { Abi, AbiItem, AbiItemType, AbiParam, StateMutability } from "./abi.types"

/** An item with more parameters than this is not read: no contract has them, and a service's ABI is not trusted. */
const MAX_PARAMS = 256

const ITEM_TYPES: ReadonlySet<string> = new Set(["function", "event", "error"] satisfies AbiItemType[])

/** An ABI as a service gave it, read into the items a decode can use. */
export type NormalizedAbi = {
  abi: Abi
  /** Functions, events and errors that were not read: malformed, or with too many parameters. */
  omitted: number
}

function normalizeType(type: string, components: AbiParam[] | undefined): string | undefined {
  let element = type
  for (let array = splitArray(element); array; array = splitArray(element)) {
    if (array.length === 0) return undefined
    element = array.element
  }
  const suffix = type.slice(element.length)
  if (element === "tuple") return components && components.length > 0 ? type : undefined
  const base = elementaryType(element)
  return base === undefined || components !== undefined ? undefined : `${base}${suffix}`
}

function normalizeParam(raw: unknown, allowIndexed: boolean, depth: number): AbiParam | undefined {
  if (!isPlainObject(raw) || typeof raw.type !== "string" || depth > MAX_NESTING) return undefined
  let components: AbiParam[] | undefined
  if (raw.components !== undefined) {
    components = normalizeParams(raw.components, false, depth + 1)
    if (components === undefined) return undefined
  }
  const type = normalizeType(raw.type, components)
  if (type === undefined) return undefined
  const named = typeof raw.name === "string" && isIdentifier(raw.name)
  return {
    ...(named ? { name: raw.name as string } : {}),
    type,
    ...(allowIndexed && raw.indexed === true ? { indexed: true } : {}),
    ...(components ? { components } : {}),
  }
}

function normalizeParams(raw: unknown, allowIndexed: boolean, depth = 0): AbiParam[] | undefined {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_PARAMS) return undefined
  const params: AbiParam[] = []
  for (const entry of raw as unknown[]) {
    const param = normalizeParam(entry, allowIndexed, depth)
    if (param === undefined) return undefined
    params.push(param)
  }
  return params
}

function mutabilityOf(raw: Record<string, unknown>): StateMutability | undefined {
  if (typeof raw.stateMutability === "string" && MUTABILITIES.has(raw.stateMutability)) {
    return raw.stateMutability as StateMutability
  }
  if (raw.payable === true) return "payable"
  if (raw.constant === true) return "view"
  return undefined
}

function normalizeItem(raw: Record<string, unknown>, type: AbiItemType): AbiItem | undefined {
  if (typeof raw.name !== "string" || !isIdentifier(raw.name)) return undefined
  const inputs = normalizeParams(raw.inputs, type === "event")
  if (inputs === undefined) return undefined
  if (type !== "function") {
    return { type, name: raw.name, inputs, ...(type === "event" && raw.anonymous === true ? { anonymous: true } : {}) }
  }
  const outputs = normalizeParams(raw.outputs, false)
  if (outputs === undefined) return undefined
  const stateMutability = mutabilityOf(raw)
  return { type, name: raw.name, inputs, outputs, ...(stateMutability === undefined ? {} : { stateMutability }) }
}

/**
 * The functions, events and errors of a JSON ABI as a service gave it. An entry of another kind (a constructor, a
 * fallback) is left out, and one that is malformed (a type that is none, a tuple without components, a name that is
 * no identifier) is counted in `omitted`; every type is read as its canonical form (`uint` as `uint256`). A value
 * that is no list gives an empty ABI.
 */
export function normalizeAbi(raw: unknown): NormalizedAbi {
  const abi: Abi = []
  let omitted = 0
  if (!Array.isArray(raw)) return { abi, omitted }
  for (const entry of raw as unknown[]) {
    if (!isPlainObject(entry) || typeof entry.type !== "string") {
      omitted++
    } else if (ITEM_TYPES.has(entry.type)) {
      const item = normalizeItem(entry, entry.type as AbiItemType)
      if (item) abi.push(item)
      else omitted++
    }
  }
  return { abi, omitted }
}
