import { cutHex } from "./decode.cut"
import { PROGRAM_NAMES, type KnownDecoding } from "./decode.known"
import { decodeWithIdl } from "./idl.decode"
import { shortName } from "./idl.parse"
import type { IdlLookup } from "./idl.types"
import type { ResolvedKey } from "./lookup"
import type { DecodedInstruction } from "./read.decode.schema"

/** One instruction to describe: its program and accounts as resolved, and its data. */
export type InstructionInput = { program: ResolvedKey | undefined; accounts: ResolvedKey[]; data: Uint8Array }

/** What looking for a program's IDL found, and whether it came from the cache. */
export type IdlAnswer = { lookup: IdlLookup; cached: boolean }

function accountsOf(accounts: readonly ResolvedKey[], roleAt: (index: number) => string | null) {
  return accounts.map(({ address, signer, writable, lookup }, index) => ({
    address,
    role: roleAt(index),
    signer,
    writable,
    ...(lookup === undefined ? {} : { lookup }),
  }))
}

function unknownInstruction(
  { program, accounts, data }: InstructionInput,
  name: string | null,
  note?: string,
): DecodedInstruction {
  const { hex, truncated_from } = cutHex(data)
  return {
    program: { address: program?.address ?? null, name },
    name: null,
    args: null,
    accounts: accountsOf(accounts, () => null),
    source: "unknown",
    data_bytes: data.length,
    data: hex,
    ...(truncated_from === undefined ? {} : { data_truncated_from: truncated_from }),
    ...(note === undefined ? {} : { note }),
  }
}

function knownInstruction(input: InstructionInput, name: string | null, known: KnownDecoding): DecodedInstruction {
  const { program, accounts, data } = input
  const raw = known.error === undefined ? undefined : cutHex(data)
  return {
    program: { address: program?.address ?? null, name },
    name: known.name,
    args: known.args,
    ...(known.truncated.length === 0 ? {} : { truncated: known.truncated }),
    accounts: accountsOf(accounts, (index) => known.roles[index] ?? known.rest ?? null),
    source: "known",
    data_bytes: data.length,
    ...(raw === undefined ? {} : { data: raw.hex }),
    ...(raw?.truncated_from === undefined ? {} : { data_truncated_from: raw.truncated_from }),
    ...(known.error === undefined ? {} : { error: known.error }),
    ...(known.warning === undefined ? {} : { warning: known.warning }),
    ...(known.note === undefined ? {} : { note: known.note }),
  }
}

function idlInstruction(input: InstructionInput, answer: IdlAnswer): DecodedInstruction | undefined {
  if (answer.lookup.status !== "read") return undefined
  const { loaded } = answer.lookup
  const { idl } = loaded
  if (idl.format === "codama") return undefined
  const { program, accounts, data } = input
  const decoded = decodeWithIdl(idl, data)
  if (decoded === undefined) return undefined
  const raw = decoded.error === undefined ? undefined : cutHex(data)
  const origin = { source: loaded.source, address: loaded.address, format: idl.format, cached: answer.cached }
  return {
    program: { address: program?.address ?? null, name: idl.name === null ? null : shortName(idl.name) },
    name: decoded.name,
    args: decoded.args,
    ...(decoded.truncated.length === 0 ? {} : { truncated: decoded.truncated }),
    accounts: accountsOf(accounts, (index) => decoded.roles[index]?.name ?? null),
    source: "idl",
    idl: origin,
    data_bytes: data.length,
    ...(raw === undefined ? {} : { data: raw.hex }),
    ...(raw?.truncated_from === undefined ? {} : { data_truncated_from: raw.truncated_from }),
    ...(decoded.error === undefined ? {} : { error: decoded.error }),
    ...(decoded.trailing > 0 ? { note: `${decoded.trailing} bytes follow the arguments.` } : {}),
  }
}

/**
 * One instruction as a result shows it. A known program's decoding wins; else the program's IDL decodes it when one
 * was read and holds an instruction with the data's discriminator; else it is `unknown`, with its data and the
 * accounts unnamed. A Codama IDL is never used to decode.
 */
export function describeInstruction(
  input: InstructionInput,
  known: KnownDecoding | undefined,
  idl: IdlAnswer | undefined,
): DecodedInstruction {
  const address = input.program?.address ?? null
  const knownName = address === null ? null : (PROGRAM_NAMES[address] ?? null)
  if (known !== undefined) return knownInstruction(input, knownName, known)
  const described = idl === undefined ? undefined : idlInstruction(input, idl)
  if (described !== undefined) return described
  const idlName =
    idl?.lookup.status === "read" && idl.lookup.loaded.idl.name !== null ? shortName(idl.lookup.loaded.idl.name) : null
  if (idl?.lookup.status === "read") {
    const note =
      idl.lookup.loaded.idl.format === "codama"
        ? "The program's IDL is a Codama one, which is not used to decode."
        : "No instruction of the program's IDL has this data's discriminator."
    return unknownInstruction(input, knownName ?? idlName, note)
  }
  return unknownInstruction(
    input,
    knownName,
    knownName === null ? undefined : "This instruction is not one the package decodes.",
  )
}
