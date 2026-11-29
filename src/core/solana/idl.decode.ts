import { equalBytes } from "@noble/curves/utils.js"
import type { JsonValue } from "../errors"
import type { CutPart } from "./decode.cut"
import { BorshError, decodeBorshArgs } from "./idl.borsh"
import type { AnchorIdl, IdlAccountRole } from "./idl.types"

/**
 * An instruction decoded with an IDL: its name and the roles the IDL gives its accounts (nested groups flattened),
 * and either its arguments (what was cut inside them, and how many bytes followed them) or why they did not decode.
 */
export type IdlDecoding = {
  name: string
  roles: IdlAccountRole[]
  args: Record<string, JsonValue> | null
  truncated: CutPart[]
  trailing: number
  error?: string
}

/**
 * The instruction of `idl` whose discriminator `data` starts with (the longest when several do), with its arguments
 * read as Borsh by the IDL's types. A discriminator is 8 bytes unless the IDL gives another length. `undefined` when
 * no instruction matches; data that does not decode as the instruction's types say is `{ name, error }` and never a
 * throw.
 */
export function decodeWithIdl(idl: AnchorIdl, data: Uint8Array): IdlDecoding | undefined {
  const matches = idl.instructions.filter(
    ({ discriminator }) =>
      data.length >= discriminator.length && equalBytes(data.subarray(0, discriminator.length), discriminator),
  )
  const instruction = matches.reduce<(typeof matches)[number] | undefined>(
    (best, next) => (best === undefined || next.discriminator.length > best.discriminator.length ? next : best),
    undefined,
  )
  if (instruction === undefined) return undefined
  const { name, accounts: roles } = instruction
  try {
    const { args, truncated, trailing } = decodeBorshArgs(
      instruction.args,
      data.subarray(instruction.discriminator.length),
      idl.types,
    )
    return { name, roles, args, truncated, trailing }
  } catch (error) {
    if (!(error instanceof BorshError)) throw error
    return {
      name,
      roles,
      args: null,
      truncated: [],
      trailing: 0,
      error: `The arguments do not decode: ${error.message}.`,
    }
  }
}
