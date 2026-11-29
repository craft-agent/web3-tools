import { base58 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { SOLANA_ADDRESS_BYTES } from "./address"
import type { SolanaAccount } from "./reads"

/** Which loader owns a program: by its owner. `none` is an owner that is none of the loaders. */
export type ProgramLoader = "bpf_upgradeable" | "bpf_loader_2" | "bpf_loader_1" | "loader_v4" | "native" | "none"

/** The deployment status Loader v4 gives a program. */
export type LoaderV4Status = "retracted" | "deployed" | "finalized"

const LOADERS: Readonly<Record<string, ProgramLoader>> = {
  [SOLANA_PROGRAMS.bpfLoaderUpgradeableProgram]: "bpf_upgradeable",
  [SOLANA_PROGRAMS.bpfLoader2Program]: "bpf_loader_2",
  [SOLANA_PROGRAMS.bpfLoader1Program]: "bpf_loader_1",
  [SOLANA_PROGRAMS.loaderV4Program]: "loader_v4",
  [SOLANA_PROGRAMS.nativeLoaderProgram]: "native",
}

/**
 * The layouts of the loaders' accounts, as `solana-sdk` lays them out (anza-xyz/solana-sdk @ 7b382f6):
 * - BPF Upgradeable Loader (`loader-v3-interface/src/state.rs`, `UpgradeableLoaderState`, a u32 variant and then the
 *   fields): a Program account is variant 2 and the address of its ProgramData (36 bytes); a ProgramData account is
 *   variant 3, the u64 slot it was last deployed in, a 1-byte option tag and the upgrade authority (45 bytes), then the
 *   program's code.
 * - Loader v4 (`solana-loader-v4-interface` 3.1.0, `src/state.rs`, `LoaderV4State`, a `repr(C)` struct at the start of
 *   the program account itself): the u64 slot of the last deployment, 32 bytes that are the authority (or, once
 *   finalized, the next version), and the u64 status (0 retracted, 1 deployed, 2 finalized), 48 bytes in all, then
 *   the program's code.
 */
const PROGRAM_VARIANT = 2
const PROGRAM_DATA_VARIANT = 3
const PROGRAM_ACCOUNT_BYTES = 36
const PROGRAM_DATA_ADDRESS_OFFSET = 4
const PROGRAM_DATA_HEADER_BYTES = 45
const PROGRAM_DATA_SLOT_OFFSET = 4
const PROGRAM_DATA_TAG_OFFSET = 12
const PROGRAM_DATA_AUTHORITY_OFFSET = 13
const V4_HEADER_BYTES = 48
const V4_ADDRESS_OFFSET = 8
const V4_STATUS_OFFSET = 40
const V4_STATUSES: readonly LoaderV4Status[] = ["retracted", "deployed", "finalized"]

/** The loader whose program owns `owner`'s accounts, by owner address. */
export function loaderOf(owner: string): ProgramLoader {
  return Object.hasOwn(LOADERS, owner) ? LOADERS[owner] : "none"
}

function viewOf(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength)
}

/** The address of a Program account's ProgramData, or `undefined` when the account is not one. */
export function programDataAddress(program: SolanaAccount): string | undefined {
  const { data } = program
  if (
    data === undefined ||
    data.length < PROGRAM_ACCOUNT_BYTES ||
    viewOf(data).getUint32(0, true) !== PROGRAM_VARIANT
  ) {
    return undefined
  }
  return base58.encode(data.subarray(PROGRAM_DATA_ADDRESS_OFFSET, PROGRAM_ACCOUNT_BYTES))
}

/** What a ProgramData account says: the slot of the last deployment, the upgrade authority (`null` once immutable) and its size. */
export type ProgramDataFacts = { slot: bigint; authority: string | null; size: number }

/** The facts of a ProgramData account, or `undefined` when it is not one this owner holds. */
export function programDataFacts(account: SolanaAccount): ProgramDataFacts | undefined {
  const { data } = account
  if (
    account.owner !== SOLANA_PROGRAMS.bpfLoaderUpgradeableProgram ||
    data === undefined ||
    data.length < PROGRAM_DATA_HEADER_BYTES
  ) {
    return undefined
  }
  const view = viewOf(data)
  if (view.getUint32(0, true) !== PROGRAM_DATA_VARIANT || data[PROGRAM_DATA_TAG_OFFSET] > 1) return undefined
  const authority =
    data[PROGRAM_DATA_TAG_OFFSET] === 1
      ? base58.encode(
          data.subarray(PROGRAM_DATA_AUTHORITY_OFFSET, PROGRAM_DATA_AUTHORITY_OFFSET + SOLANA_ADDRESS_BYTES),
        )
      : null
  return { slot: view.getBigUint64(PROGRAM_DATA_SLOT_OFFSET, true), authority, size: account.space }
}

/** What a Loader v4 program account says: the slot of its last deployment, its status and who holds it. */
export type LoaderV4Facts = {
  slot: bigint
  status: LoaderV4Status
  /** The authority while the program is not finalized. */
  authority: string | null
  /** The program a finalized program forwards to; `null` when it forwards nowhere (all zeros) or is not finalized. */
  nextVersion: string | null
}

/** The facts of a Loader v4 program account, or `undefined` when its first 48 bytes are not a state. */
export function loaderV4Facts(program: SolanaAccount): LoaderV4Facts | undefined {
  const { data } = program
  if (data === undefined || data.length < V4_HEADER_BYTES) return undefined
  const view = viewOf(data)
  const status = V4_STATUSES[Number(view.getBigUint64(V4_STATUS_OFFSET, true))]
  if (status === undefined) return undefined
  const address = data.subarray(V4_ADDRESS_OFFSET, V4_ADDRESS_OFFSET + SOLANA_ADDRESS_BYTES)
  const named = address.some((byte) => byte !== 0) ? base58.encode(address) : null
  return {
    slot: view.getBigUint64(0, true),
    status,
    authority: status === "finalized" ? null : named,
    nextVersion: status === "finalized" ? named : null,
  }
}
