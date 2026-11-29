import { isPlainObject } from "../rpc/mask"
import { cutText } from "./decode.cut"
import { PROGRAM_NAMES } from "./decode.known"
import type { IdlLookup } from "./idl.types"
import { MAX_ERROR_CHARS, type TransactionDetail } from "./read.transaction.schema"

/** How the runtime logs a failed program: `Program <id> failed: custom program error: 0x<code in hex>`. */
const CUSTOM_FAILURE_LOG = /^Program (\w+) failed: custom program error: 0x([0-9a-f]+)$/i

const HEX = 16

/** What a transaction's error says, before an IDL names its custom code. */
export type ParsedError = Omit<NonNullable<TransactionDetail["error"]>, "custom_error">

function codeOf(reason: Record<string, unknown>): number | null {
  const { Custom: custom } = reason
  return typeof custom === "number" && Number.isInteger(custom) ? custom : null
}

/**
 * The error `err` of a transaction as the cluster shows it: a bare name (`AccountNotFound`), or an object keyed by the
 * name (`InstructionError: [index, reason]`, where the reason is a name or an object such as `{ Custom: 6000 }`).
 */
export function parseError(err: unknown): ParsedError {
  const message = (JSON.stringify(err) ?? "null").slice(0, MAX_ERROR_CHARS)
  const none = { instruction_index: null, instruction_error: null, custom_code: null, message }
  if (typeof err === "string") return { kind: err, ...none }
  if (!isPlainObject(err)) return { kind: "Unknown", ...none }
  const [kind = "Unknown"] = Object.keys(err)
  const { InstructionError: failure } = err
  if (!Array.isArray(failure) || failure.length !== 2) return { kind, ...none }
  const [index, reason] = failure
  const instruction_index = typeof index === "number" && Number.isInteger(index) ? index : null
  if (typeof reason === "string") return { kind, ...none, instruction_index, instruction_error: reason }
  if (!isPlainObject(reason)) return { kind, ...none, instruction_index }
  return {
    kind,
    ...none,
    instruction_index,
    instruction_error: Object.keys(reason)[0] ?? null,
    custom_code: codeOf(reason),
  }
}

/**
 * The program that raised custom error `code`: the first the log says failed with that code (a program that was called
 * fails before the one that called it, which passes the error on), else the program of the outer instruction at
 * `index`; `undefined` when neither says.
 */
export function failingProgram(
  code: number,
  index: number | null,
  logs: readonly string[],
  outerPrograms: readonly (string | undefined)[],
): string | undefined {
  for (const line of logs) {
    const match = CUSTOM_FAILURE_LOG.exec(line)
    if (match !== null && Number.parseInt(match[2], HEX) === code) return match[1]
  }
  return index === null ? undefined : outerPrograms[index]
}

/** The name and message the IDL of `lookup` gives custom error `code`; `undefined` when no IDL was read or it lists none. */
export function idlError(
  lookup: IdlLookup | undefined,
  code: number,
): { name: string; message: string | null } | undefined {
  if (lookup?.status !== "read") return undefined
  const found = lookup.loaded.idl.errors.find((error) => error.code === code)
  return found === undefined
    ? undefined
    : { name: found.name, message: found.msg === null ? null : cutText(found.msg).text }
}

/**
 * Why custom error `code` of `program` (`undefined` when nothing says which program raised it) is unnamed: a program of
 * the chain table has no IDL looked up, an IDL was not read, or the one read lists no such error.
 */
export function whyUnnamed(program: string | undefined, code: number, lookup: IdlLookup | undefined): string {
  if (program === undefined) return `The custom error ${code} is not named: which program raised it is not known.`
  const name = PROGRAM_NAMES[program]
  const subject = `The custom error ${code} of program ${program}${name === undefined ? "" : ` (${name})`} is not named`
  if (name !== undefined) return `${subject}: the package knows no error list of that program.`
  if (lookup?.status === "not_read") return `${subject}: its IDL was not read: ${lookup.reason}`
  if (lookup?.status === "read") return `${subject}: its IDL lists no error with that code.`
  return `${subject}: the program publishes no IDL.`
}
