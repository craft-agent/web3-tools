import { sha256 } from "@noble/hashes/sha2.js"
import { utf8ToBytes } from "@noble/hashes/utils.js"
import { isPlainObject } from "../rpc/mask"
import {
  IdlUnreadable,
  type AnchorIdl,
  type CodamaIdl,
  type IdlAccountRole,
  type IdlError,
  type IdlField,
  type IdlInstructionDef,
  type ParsedIdl,
} from "./idl.types"

/** The bytes of the discriminator Anchor derives from an instruction's name when an IDL gives none. */
const DERIVED_DISCRIMINATOR_BYTES = 8

/** The deepest a group of instruction accounts nests, and the most accounts an instruction lists. */
const MAX_ACCOUNT_DEPTH = 4
const MAX_ACCOUNTS = 256

/** The longest name, type label or version shown; a longer one is cut and ends in `…`. */
const MAX_NAME_CHARS = 128

type Json = Record<string, unknown>

function listOf(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isPlainObject) : []
}

function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

/** `text` cut to {@link MAX_NAME_CHARS} characters, with `…` where it was cut. */
export function shortName(text: string): string {
  return text.length > MAX_NAME_CHARS ? `${text.slice(0, MAX_NAME_CHARS)}…` : text
}

function nameOf(item: Json): string {
  return shortName(textOf(item.name) ?? "?")
}

/** Anchor's snake case of an instruction name (`initializeMint` is `initialize_mint`), which its discriminator hashes. */
export function snakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase()
}

function discriminatorOf(item: Json, name: string): Uint8Array {
  const given = item.discriminator
  if (
    Array.isArray(given) &&
    given.length > 0 &&
    given.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  ) {
    return Uint8Array.from(given as number[])
  }
  return sha256(utf8ToBytes(`global:${snakeCase(name)}`)).subarray(0, DERIVED_DISCRIMINATOR_BYTES)
}

function flattenAccounts(items: unknown, prefix = "", depth = 0, out: IdlAccountRole[] = []): IdlAccountRole[] {
  for (const item of listOf(items)) {
    if (out.length >= MAX_ACCOUNTS) break
    const name = `${prefix}${nameOf(item)}`
    if (Array.isArray(item.accounts) && depth < MAX_ACCOUNT_DEPTH) {
      flattenAccounts(item.accounts, `${name}.`, depth + 1, out)
    } else {
      out.push({
        name,
        signer: item.signer === true || item.isSigner === true,
        writable: item.writable === true || item.isMut === true,
      })
    }
  }
  return out
}

function instructionOf(item: Json): IdlInstructionDef {
  const name = nameOf(item)
  const args: IdlField[] = listOf(item.args).map((arg) => ({ name: nameOf(arg), type: arg.type }))
  return {
    name,
    discriminator: discriminatorOf(item, textOf(item.name) ?? ""),
    accounts: flattenAccounts(item.accounts),
    args,
  }
}

function typesOf(value: unknown): Map<string, unknown> {
  const types = new Map<string, unknown>()
  for (const item of listOf(value)) {
    if (typeof item.name === "string") types.set(item.name, item.type)
  }
  return types
}

function namesOf(value: unknown): string[] {
  return listOf(value).map(nameOf)
}

function errorsOf(value: unknown, message: "msg" | "message"): IdlError[] {
  return listOf(value).map((item) => ({
    code: typeof item.code === "number" && Number.isInteger(item.code) ? item.code : null,
    name: nameOf(item),
    msg: textOf(item[message]),
  }))
}

function parseAnchor(idl: Json): AnchorIdl {
  const meta = isPlainObject(idl.metadata) ? idl.metadata : {}
  const instructions = listOf(idl.instructions).map(instructionOf)
  const current =
    typeof idl.address === "string" ||
    isPlainObject(idl.metadata) ||
    listOf(idl.instructions).some((item) => Array.isArray(item.discriminator))
  return {
    format: current ? "anchor" : "anchor_pre_0_30",
    name: textOf(meta.name) ?? textOf(idl.name),
    version: textOf(meta.version) ?? textOf(idl.version),
    description: textOf(meta.description),
    instructions,
    types: typesOf(idl.types),
    accounts: namesOf(idl.accounts),
    events: namesOf(idl.events),
    errors: errorsOf(idl.errors, "msg"),
  }
}

function parseCodama(root: Json): CodamaIdl {
  const program = isPlainObject(root.program) ? root.program : {}
  return {
    format: "codama",
    name: textOf(program.name),
    version: textOf(program.version),
    description: null,
    instructionNames: namesOf(program.instructions),
    accounts: namesOf(program.accounts),
    events: [],
    errors: errorsOf(program.errors, "message"),
  }
}

/**
 * The IDL `text` holds: Anchor 0.30 and later, Anchor before it (a discriminator is derived from each name,
 * `sha256("global:" + snake_case(name))[0..8]`), or Codama (named only: nothing decodes with it). Text that is not
 * JSON, not an object or none of these is `IdlUnreadable`, saying which.
 */
export function parseIdlText(text: string): ParsedIdl {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new IdlUnreadable("The IDL does not parse as JSON.")
  }
  if (!isPlainObject(json)) throw new IdlUnreadable("The IDL is not a JSON object.")
  if (json.kind === "rootNode") return parseCodama(json)
  if (Array.isArray(json.instructions)) return parseAnchor(json)
  throw new IdlUnreadable("The IDL is neither an Anchor IDL (no instructions) nor a Codama one (no root node).")
}
