import { sha256 } from "@noble/hashes/sha2.js"
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import { base58 } from "@scure/base"
import { deflateSync, gzipSync } from "node:zlib"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { idlAddresses } from "./idl.account"
import type { FakeSolanaCluster } from "./testing.cluster"

/** The fields of Program Metadata's header that are one byte, by name, as the program numbers them. */
const ENCODINGS = { none: 0, utf8: 1, base58: 2, base64: 3 } as const
const COMPRESSIONS = { none: 0, gzip: 1, zlib: 2 } as const
const FORMATS = { none: 0, json: 1, yaml: 2, toml: 3 } as const
const SOURCES = { direct: 0, url: 1, external: 2 } as const

const PMP_HEADER_BYTES = 96
const IDL_SEED_BYTES = 16

/** What a Program Metadata `idl` account is made with; every field has a default: canonical, direct, JSON, zlib, UTF-8. */
export type ProgramMetadataInit = {
  /** The IDL's text; packed as `compression` says. */
  content?: string
  /** The data as stored, replacing `content` (it is not compressed again). */
  stored?: Uint8Array
  authority?: string | null
  canonical?: boolean
  source?: keyof typeof SOURCES
  format?: keyof typeof FORMATS
  compression?: keyof typeof COMPRESSIONS
  encoding?: keyof typeof ENCODINGS
  /** The account's discriminator: 2 for a metadata account, 1 for an unfinished upload. */
  discriminator?: number
  /** The program the header names; defaults to the program the account is for. */
  headerProgram?: string
  owner?: string
}

function packed(text: string, compression: keyof typeof COMPRESSIONS): Uint8Array {
  const bytes = utf8ToBytes(text)
  if (compression === "zlib") return deflateSync(bytes)
  return compression === "gzip" ? gzipSync(bytes) : bytes
}

/** The data of a Program Metadata account for the `idl` seed of `program`: 96 bytes of header, then the stored data. */
export function programMetadataData(program: string, init: ProgramMetadataInit): Uint8Array {
  const stored = init.stored ?? packed(init.content ?? "{}", init.compression ?? "zlib")
  const header = new Uint8Array(PMP_HEADER_BYTES)
  header[0] = init.discriminator ?? 2
  header.set(base58.decode(init.headerProgram ?? program), 1)
  if (init.authority) header.set(base58.decode(init.authority), 33)
  header[66] = (init.canonical ?? true) ? 1 : 0
  header.set(utf8ToBytes("idl").subarray(0, IDL_SEED_BYTES), 67)
  header[83] = ENCODINGS[init.encoding ?? "utf8"]
  header[84] = COMPRESSIONS[init.compression ?? "zlib"]
  header[85] = FORMATS[init.format ?? "json"]
  header[86] = SOURCES[init.source ?? "direct"]
  new DataView(header.buffer).setUint32(87, stored.length, true)
  return concatBytes(header, stored)
}

/** Puts the canonical Program Metadata `idl` account of `program` in the cluster, and returns its address. */
export function addProgramMetadataIdl(
  cluster: FakeSolanaCluster,
  program: string,
  init: ProgramMetadataInit = {},
): string {
  const { programMetadata } = idlAddresses(program)
  cluster.setAccount(programMetadata, {
    owner: init.owner ?? SOLANA_PROGRAMS.programMetadataProgram,
    data: programMetadataData(program, init),
  })
  return programMetadata
}

/** What a legacy Anchor IDL account is made with. */
export type AnchorIdlInit = {
  content: string
  /** An all-zero authority is an erased one: pass `null`. */
  authority: string | null
  /** The data as stored, replacing the compressed `content`. */
  stored?: Uint8Array
  owner?: string
}

/** Puts the legacy Anchor IDL account of `program`, owned by the program, in the cluster, and returns its address. */
export function addAnchorIdl(cluster: FakeSolanaCluster, program: string, init: AnchorIdlInit): string {
  const { anchorLegacy } = idlAddresses(program)
  const stored = init.stored ?? deflateSync(utf8ToBytes(init.content))
  const length = new Uint8Array(4)
  new DataView(length.buffer).setUint32(0, stored.length, true)
  const authority = init.authority === null ? new Uint8Array(32) : base58.decode(init.authority)
  const discriminator = sha256(utf8ToBytes("internal:IdlAccount")).subarray(0, 8)
  cluster.setAccount(anchorLegacy, {
    owner: init.owner ?? program,
    data: concatBytes(discriminator, authority, length, stored),
  })
  return anchorLegacy
}
