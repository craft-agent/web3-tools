import { concatBytes } from "@noble/hashes/utils.js"
import { base58 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import type { FakeSolanaCluster } from "./testing.cluster"

/** The deactivation slot of a table that is not deactivated: `u64::MAX`. */
const NOT_DEACTIVATED = 2n ** 64n - 1n

const TABLE_META_BYTES = 56
const DEFAULT_CODE_BYTES = 100
const ADDRESS_BYTES = 32

/** Where `LookupTableMeta` keeps the deactivation slot, the flag that an authority is set, and the authority. */
const TABLE_DEACTIVATION_AT = 4
const TABLE_AUTHORITY_FLAG_AT = 21
const TABLE_AUTHORITY_AT = 22

function u32le(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, true)
  return bytes
}

function u64le(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, value, true)
  return bytes
}

/** What an Address Lookup Table is made with. */
export type LookupTableInit = {
  addresses: readonly string[]
  authority?: string | null
  /** Defaults to not deactivated. */
  deactivationSlot?: bigint
  /** Defaults to the Address Lookup Table program. */
  owner?: string
  /** Replaces the whole account data, for a table that is malformed. */
  data?: Uint8Array
}

/** The data of an Address Lookup Table: the 56-byte header of `LookupTableMeta` and then the addresses. */
export function lookupTableData(init: LookupTableInit): Uint8Array {
  const meta = new Uint8Array(TABLE_META_BYTES)
  meta.set(u32le(1), 0)
  meta.set(u64le(init.deactivationSlot ?? NOT_DEACTIVATED), TABLE_DEACTIVATION_AT)
  if (init.authority) {
    meta[TABLE_AUTHORITY_FLAG_AT] = 1
    meta.set(base58.decode(init.authority), TABLE_AUTHORITY_AT)
  }
  return concatBytes(meta, ...init.addresses.map((address) => base58.decode(address)))
}

/** Puts an Address Lookup Table at `address`. */
export function addLookupTable(cluster: FakeSolanaCluster, address: string, init: LookupTableInit): FakeSolanaCluster {
  return cluster.setAccount(address, {
    owner: init.owner ?? SOLANA_PROGRAMS.addressLookupTableProgram,
    data: init.data ?? lookupTableData(init),
  })
}

/** What a BPF Upgradeable Loader program is made with. */
export type UpgradeableProgramInit = {
  programData: string
  /** `null` for an immutable program. */
  authority: string | null
  slot: bigint
  /** The size of the code after the 45-byte header of the ProgramData account. */
  codeBytes?: number
}

/** Puts a program of the BPF Upgradeable Loader at `program`, and its ProgramData at `init.programData`. */
export function addUpgradeableProgram(
  cluster: FakeSolanaCluster,
  program: string,
  init: UpgradeableProgramInit,
): FakeSolanaCluster {
  const loader = SOLANA_PROGRAMS.bpfLoaderUpgradeableProgram
  const authority =
    init.authority === null ? new Uint8Array(1 + ADDRESS_BYTES) : Uint8Array.of(1, ...base58.decode(init.authority))
  const code = new Uint8Array(init.codeBytes ?? DEFAULT_CODE_BYTES)
  return cluster
    .setAccount(program, {
      owner: loader,
      executable: true,
      data: concatBytes(u32le(2), base58.decode(init.programData)),
    })
    .setAccount(init.programData, { owner: loader, data: concatBytes(u32le(3), u64le(init.slot), authority, code) })
}

/** What an SPL Token multisig account is made with: its signers and how many must sign. */
export type MultisigInit = {
  signers: readonly string[]
  required: number
  /** Defaults to the Token program. */
  program?: string
}

/** The bytes of an SPL Token multisig account. */
const MULTISIG_BYTES = 355

/** Puts an SPL Token multisig account at `address`, which a node's `jsonParsed` shows with its threshold and signers. */
export function addMultisig(cluster: FakeSolanaCluster, address: string, init: MultisigInit): FakeSolanaCluster {
  const program = init.program ?? SOLANA_PROGRAMS.tokenProgram
  const info = {
    isInitialized: true,
    numRequiredSigners: init.required,
    numValidSigners: init.signers.length,
    signers: [...init.signers],
  }
  return cluster.setAccount(address, {
    owner: program,
    space: MULTISIG_BYTES,
    parsed: {
      program: program === SOLANA_PROGRAMS.tokenProgram ? "spl-token" : "spl-token-2022",
      type: "multisig",
      info,
    },
  })
}

/** What a Loader v4 program is made with. */
export type LoaderV4Init = {
  slot: bigint
  /** The authority, or, once finalized, the next version. */
  address: string | null
  status: "retracted" | "deployed" | "finalized"
  codeBytes?: number
}

const V4_STATUSES = { retracted: 0n, deployed: 1n, finalized: 2n } as const

/** Puts a Loader v4 program at `program`: its state is the first 48 bytes of the account itself. */
export function addLoaderV4Program(cluster: FakeSolanaCluster, program: string, init: LoaderV4Init): FakeSolanaCluster {
  const address = init.address === null ? new Uint8Array(ADDRESS_BYTES) : base58.decode(init.address)
  const code = new Uint8Array(init.codeBytes ?? DEFAULT_CODE_BYTES)
  return cluster.setAccount(program, {
    owner: SOLANA_PROGRAMS.loaderV4Program,
    executable: true,
    data: concatBytes(u64le(init.slot), address, u64le(V4_STATUSES[init.status]), code),
  })
}
