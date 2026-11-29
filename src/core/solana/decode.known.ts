import { SOLANA_PROGRAMS } from "../chains/solana"
import { U32_BYTES } from "./decode.known.cursor"
import {
  ASSOCIATED_TOKEN_INSTRUCTIONS,
  COMPUTE_BUDGET_INSTRUCTIONS,
  decodeMemo,
  LOOKUP_TABLE_INSTRUCTIONS,
  STAKE_INSTRUCTIONS,
} from "./decode.known.misc"
import { decodeSpec, type KnownDecoding, type KnownSpec } from "./decode.known.spec"
import { SYSTEM_INSTRUCTIONS } from "./decode.known.system"
import { FIRST_TOKEN_2022_TAG, TOKEN_INSTRUCTIONS } from "./decode.known.token"

export type { KnownArgs } from "./decode.known.cursor"
export type { KnownDecoding } from "./decode.known.spec"

/** The names the programs of the chain table go by in a result. */
export const PROGRAM_NAMES: Readonly<Record<string, string>> = {
  [SOLANA_PROGRAMS.systemProgram]: "System Program",
  [SOLANA_PROGRAMS.tokenProgram]: "Token Program",
  [SOLANA_PROGRAMS.token2022Program]: "Token-2022 Program",
  [SOLANA_PROGRAMS.associatedTokenProgram]: "Associated Token Account Program",
  [SOLANA_PROGRAMS.computeBudgetProgram]: "Compute Budget Program",
  [SOLANA_PROGRAMS.tokenMetadataProgram]: "Token Metadata Program",
  [SOLANA_PROGRAMS.memoV1Program]: "Memo Program v1",
  [SOLANA_PROGRAMS.memoProgram]: "Memo Program v3",
  [SOLANA_PROGRAMS.memoV4Program]: "Memo Program v4",
  [SOLANA_PROGRAMS.addressLookupTableProgram]: "Address Lookup Table Program",
  [SOLANA_PROGRAMS.bpfLoaderUpgradeableProgram]: "BPF Upgradeable Loader",
  [SOLANA_PROGRAMS.bpfLoader2Program]: "BPF Loader 2",
  [SOLANA_PROGRAMS.bpfLoader1Program]: "BPF Loader 1",
  [SOLANA_PROGRAMS.loaderV4Program]: "Loader v4",
  [SOLANA_PROGRAMS.nativeLoaderProgram]: "Native Loader",
  [SOLANA_PROGRAMS.stakeProgram]: "Stake Program",
  [SOLANA_PROGRAMS.voteProgram]: "Vote Program",
  [SOLANA_PROGRAMS.programMetadataProgram]: "Program Metadata Program",
}

/** The three Memo programs. */
export const MEMO_PROGRAMS: readonly string[] = [
  SOLANA_PROGRAMS.memoV1Program,
  SOLANA_PROGRAMS.memoProgram,
  SOLANA_PROGRAMS.memoV4Program,
]

function u32Tag(data: Uint8Array): number | undefined {
  return data.length < U32_BYTES
    ? undefined
    : new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true)
}

function byTag(
  table: Readonly<Record<number, KnownSpec>>,
  tag: number | undefined,
  data: Uint8Array,
  tagBytes: number,
): KnownDecoding | undefined {
  const spec = tag === undefined ? undefined : table[tag]
  return spec === undefined ? undefined : decodeSpec(spec, data.subarray(tagBytes))
}

/**
 * The instruction `data` of `program` decoded, when `program` is one of those below and the tag is one it knows:
 * System, Token and Token-2022, Associated Token Account, Compute Budget, Memo (all three), Address Lookup Table and
 * Stake (the last two by name). `undefined` for any other program or tag. Data that does not decode as the
 * instruction says is `{ name, error }`, never a throw.
 */
export function decodeKnown(program: string, data: Uint8Array): KnownDecoding | undefined {
  if (MEMO_PROGRAMS.includes(program)) return decodeMemo(data)
  switch (program) {
    case SOLANA_PROGRAMS.systemProgram:
      return byTag(SYSTEM_INSTRUCTIONS, u32Tag(data), data, U32_BYTES)
    case SOLANA_PROGRAMS.tokenProgram:
    case SOLANA_PROGRAMS.token2022Program: {
      const tag = data[0]
      const only2022 = tag !== undefined && tag >= FIRST_TOKEN_2022_TAG && program === SOLANA_PROGRAMS.tokenProgram
      return only2022 ? undefined : byTag(TOKEN_INSTRUCTIONS, tag, data, 1)
    }
    case SOLANA_PROGRAMS.associatedTokenProgram:
      return data.length === 0
        ? decodeSpec(ASSOCIATED_TOKEN_INSTRUCTIONS[0], data)
        : byTag(ASSOCIATED_TOKEN_INSTRUCTIONS, data[0], data, 1)
    case SOLANA_PROGRAMS.computeBudgetProgram:
      return byTag(COMPUTE_BUDGET_INSTRUCTIONS, data[0], data, 1)
    case SOLANA_PROGRAMS.addressLookupTableProgram:
      return byTag(LOOKUP_TABLE_INSTRUCTIONS, u32Tag(data), data, U32_BYTES)
    case SOLANA_PROGRAMS.stakeProgram:
      return byTag(STAKE_INSTRUCTIONS, u32Tag(data), data, U32_BYTES)
    default:
      return undefined
  }
}
