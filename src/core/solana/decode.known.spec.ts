import type { CutPart } from "./decode.cut"
import { Cursor, DataShort, type KnownArgs } from "./decode.known.cursor"

/** How one instruction of a known program reads: its name, what its accounts are for and how its arguments decode. */
export type KnownSpec = {
  name: string
  /** What each account is for, in order. */
  roles: readonly string[]
  /** What an account beyond `roles` is for, such as a multisig's signers. */
  rest?: string
  /** Reads the arguments after the instruction's tag. Without it the instruction takes none. */
  args?: (cursor: Cursor) => KnownArgs
  /** Said where the instruction hands control of an account, a mint or tokens to someone else. */
  warning?: string
  /** Said where the arguments are not decoded, and why. */
  note?: string
}

/** An instruction of a known program, decoded, or the reason its data does not decode as the instruction says. */
export type KnownDecoding = {
  name: string
  args: KnownArgs | null
  roles: readonly string[]
  rest?: string
  warning?: string
  note?: string
  error?: string
  truncated: CutPart[]
}

/**
 * Decodes the `data` after an instruction's tag as `spec` says. Data that ends too early is `{ name, error }`, with no
 * arguments; bytes after the last argument are decoded around and counted in the note.
 */
export function decodeSpec(spec: KnownSpec, data: Uint8Array): KnownDecoding {
  const { name, roles, rest, warning } = spec
  const cursor = new Cursor(data)
  try {
    const args = spec.args?.(cursor) ?? {}
    const extra = cursor.remaining > 0 ? `${cursor.remaining} bytes follow the arguments.` : undefined
    const note = [spec.note, extra].filter((part) => part !== undefined).join(" ")
    return {
      name,
      args,
      roles,
      ...(rest === undefined ? {} : { rest }),
      ...(warning === undefined ? {} : { warning }),
      ...(note === "" ? {} : { note }),
      truncated: cursor.truncated,
    }
  } catch (error) {
    if (!(error instanceof DataShort)) throw error
    return {
      name,
      args: null,
      roles,
      ...(rest === undefined ? {} : { rest }),
      ...(warning === undefined ? {} : { warning }),
      error: error.message,
      truncated: [],
    }
  }
}
