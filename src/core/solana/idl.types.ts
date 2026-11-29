/** Why an IDL could not be read, in words for the result's `not_read`. */
export class IdlUnreadable extends Error {}

/** Where an IDL was published: Program Metadata's `idl` account, or the legacy Anchor IDL account. */
export type IdlSource = "program_metadata" | "anchor_legacy"

/** What an IDL is written in: Anchor 0.30 and later, Anchor before it, or Codama's node tree. */
export type IdlFormat = "anchor" | "anchor_pre_0_30" | "codama"

/** One argument of an instruction, or one field of a type, with its type as the IDL's JSON gives it. */
export type IdlField = { name: string; type: unknown }

/** One account of an instruction after nested groups are flattened to `group.name`. */
export type IdlAccountRole = { name: string; signer: boolean; writable: boolean }

/** One instruction of an Anchor IDL, with the bytes its data starts with. */
export type IdlInstructionDef = {
  name: string
  discriminator: Uint8Array
  accounts: IdlAccountRole[]
  args: IdlField[]
}

/** One error an IDL lists. */
export type IdlError = { code: number | null; name: string; msg: string | null }

type IdlCommon = {
  name: string | null
  version: string | null
  description: string | null
  /** The names of the account types, and of the events. */
  accounts: string[]
  events: string[]
  errors: IdlError[]
}

/** An Anchor IDL, ready to decode instruction data with. `types` holds each defined type's definition by name. */
export type AnchorIdl = IdlCommon & {
  format: "anchor" | "anchor_pre_0_30"
  instructions: IdlInstructionDef[]
  types: ReadonlyMap<string, unknown>
}

/** A Codama IDL: only what it names, since nothing decodes with it. */
export type CodamaIdl = IdlCommon & { format: "codama"; instructionNames: string[] }

/** An IDL as this read understands it. */
export type ParsedIdl = AnchorIdl | CodamaIdl

/** An IDL, where it came from, and who may change it (`null` when it has no authority). */
export type LoadedIdl = { source: IdlSource; address: string; authority: string | null; idl: ParsedIdl }

/**
 * What looking for a program's IDL found: one, none (both places were read and hold neither), or no answer with the
 * reason, which is never the same as none.
 */
export type IdlLookup =
  { status: "read"; loaded: LoadedIdl } | { status: "none" } | { status: "not_read"; reason: string }
