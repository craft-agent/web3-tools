import { equalBytes } from "@noble/curves/utils.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js"
import { base58, base64 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { createWithSeed, findProgramAddress, SOLANA_ADDRESS_BYTES, solanaAddressBytes } from "./address"
import { inflateBounded, type IdlCompression } from "./idl.inflate"
import { IdlUnreadable } from "./idl.types"
import type { SolanaAccount } from "./reads"

/**
 * What an IDL account holds once opened: the IDL's text and its authority (`null` when it has none).
 *
 * Layouts, as of their sources:
 * - Program Metadata (`solana-program/program-metadata` @ d5c2352): `program/src/state/header.rs` (the 96-byte header),
 *   `program/src/state/mod.rs` (the enums), `program/src/processor/initialize.rs` (the canonical address: seeds
 *   `[program, seed]` under Program Metadata, the seed `idl` padded with zeros to 16 bytes) and
 *   `clients/js/src/packData.ts` (data is decompressed, then read as the encoding says).
 * - The legacy Anchor IDL account (`coral-xyz/anchor` @ 0856c92, `lang/src/idl.rs`): an 8-byte account
 *   discriminator, the authority, a u32 length and the zlib-compressed JSON; its address is
 *   `createWithSeed(findProgramAddress([], program), "anchor:idl", program)`.
 */
export type IdlContent = { text: string; authority: string | null }

/** The seed of a program's IDL in Program Metadata, before its padding. */
const IDL_SEED = "idl"

/** The length a Program Metadata seed is padded to. */
const SEED_BYTES = 16

/** The seed of the legacy Anchor IDL account's address. */
const ANCHOR_IDL_SEED = "anchor:idl"

const ANCHOR_DISCRIMINATOR_BYTES = 8

/**
 * The discriminator of Anchor's `IdlAccount`: `#[account("internal")]` replaces the `account` of the hash's namespace
 * with `internal`, so it is `sha256("internal:IdlAccount")[0..8]` (as mainnet's IDL accounts begin).
 */
const ANCHOR_ACCOUNT_DISCRIMINATOR = sha256(utf8ToBytes("internal:IdlAccount")).subarray(0, ANCHOR_DISCRIMINATOR_BYTES)

const ANCHOR_HEADER_BYTES = 44
const ANCHOR_AUTHORITY_OFFSET = ANCHOR_DISCRIMINATOR_BYTES
const ANCHOR_LENGTH_OFFSET = 40

/** Program Metadata's header: a metadata account's discriminator, and where each field sits. */
const PMP_METADATA_DISCRIMINATOR = 2
const PMP_HEADER_BYTES = 96
const PMP_PROGRAM_OFFSET = 1
const PMP_AUTHORITY_OFFSET = 33
const PMP_CANONICAL_OFFSET = 66
const PMP_ENCODING_OFFSET = 83
const PMP_COMPRESSION_OFFSET = 84
const PMP_FORMAT_OFFSET = 85
const PMP_SOURCE_OFFSET = 86
const PMP_LENGTH_OFFSET = 87

/** The enums of the header, by the byte that stores them. */
const ENCODINGS = ["none", "utf8", "base58", "base64"] as const
const COMPRESSIONS = ["none", "gzip", "zlib"] as const satisfies readonly IdlCompression[]
const FORMATS = ["none", "json", "yaml", "toml"] as const
const SOURCES = ["direct", "url", "external"] as const

const UTF8 = new TextDecoder("utf-8", { fatal: true })

/** The two addresses a program's IDL may be at. */
export type IdlAddresses = { programMetadata: string; anchorLegacy: string }

/** The addresses of `program`'s canonical Program Metadata `idl` account and of its legacy Anchor IDL account. */
export function idlAddresses(program: string): IdlAddresses {
  const seed = new Uint8Array(SEED_BYTES)
  seed.set(utf8ToBytes(IDL_SEED))
  const programMetadata = findProgramAddress(
    [solanaAddressBytes(program, "program"), seed],
    SOLANA_PROGRAMS.programMetadataProgram,
  ).address
  const base = findProgramAddress([], program).address
  return { programMetadata, anchorLegacy: createWithSeed(base, ANCHOR_IDL_SEED, program) }
}

function dataOf(account: SolanaAccount, what: string): Uint8Array {
  if (account.data === undefined) throw new IdlUnreadable(`The ${what} came without its data.`)
  return account.data
}

function enumOf<T extends string>(values: readonly T[], byte: number, name: string): T {
  const value = values[byte]
  if (value === undefined) throw new IdlUnreadable(`The ${name} byte of the IDL's header is ${byte}, which is unknown.`)
  return value
}

function addressAt(data: Uint8Array, offset: number): string | null {
  const bytes = data.subarray(offset, offset + SOLANA_ADDRESS_BYTES)
  return bytes.every((byte) => byte === 0) ? null : base58.encode(bytes)
}

function textOf(bytes: Uint8Array, encoding: (typeof ENCODINGS)[number]): string {
  if (encoding === "none") return bytesToHex(bytes)
  if (encoding === "base58") return base58.encode(bytes)
  if (encoding === "base64") return base64.encode(bytes)
  try {
    return UTF8.decode(bytes)
  } catch {
    throw new IdlUnreadable("The IDL is not UTF-8 text.")
  }
}

/**
 * The IDL in a Program Metadata account at the canonical address of `program`'s `idl`. It must be owned by Program
 * Metadata, be a canonical metadata account of `program`, hold JSON (or a format not stated) and hold it directly: a
 * URL or another account is off-chain or elsewhere, and is not followed. Anything else is `IdlUnreadable`, saying which.
 */
export function programMetadataContent(program: string, account: SolanaAccount): IdlContent {
  if (account.owner !== SOLANA_PROGRAMS.programMetadataProgram) {
    throw new IdlUnreadable("The account is not owned by the Program Metadata program.")
  }
  const data = dataOf(account, "account")
  if (data.length < PMP_HEADER_BYTES || data[0] !== PMP_METADATA_DISCRIMINATOR) {
    throw new IdlUnreadable("The account is not a finished metadata account (it may be an unfinished upload).")
  }
  if (base58.encode(data.subarray(PMP_PROGRAM_OFFSET, PMP_PROGRAM_OFFSET + SOLANA_ADDRESS_BYTES)) !== program) {
    throw new IdlUnreadable("The account is metadata of another program.")
  }
  if (data[PMP_CANONICAL_OFFSET] === 0) throw new IdlUnreadable("The account is not canonical.")
  const source = enumOf(SOURCES, data[PMP_SOURCE_OFFSET], "data source")
  if (source === "url") throw new IdlUnreadable("The IDL lives off-chain, at a URL, which is never fetched.")
  if (source === "external") throw new IdlUnreadable("The IDL lives in another account, which is not followed.")
  // Format `none` is "not stated", and mainnet holds IDLs of that kind (Orca Whirlpool's, Program Metadata's own) whose
  // content is JSON, so it is tried as JSON; only a format that says it is not JSON is refused.
  const format = enumOf(FORMATS, data[PMP_FORMAT_OFFSET], "format")
  if (format === "yaml" || format === "toml") {
    throw new IdlUnreadable(`The IDL is stored as ${format}, and only JSON is read.`)
  }
  const length = new DataView(data.buffer, data.byteOffset).getUint32(PMP_LENGTH_OFFSET, true)
  if (length > data.length - PMP_HEADER_BYTES)
    throw new IdlUnreadable("The account holds less data than its header says.")
  const packed = data.subarray(PMP_HEADER_BYTES, PMP_HEADER_BYTES + length)
  const compression = enumOf(COMPRESSIONS, data[PMP_COMPRESSION_OFFSET], "compression")
  const encoding = enumOf(ENCODINGS, data[PMP_ENCODING_OFFSET], "encoding")
  return {
    text: textOf(inflateBounded(packed, compression), encoding),
    authority: addressAt(data, PMP_AUTHORITY_OFFSET),
  }
}

/**
 * The IDL in the legacy Anchor IDL account of `program`: owned by the program, with Anchor's discriminator for
 * `IdlAccount`, and zlib-compressed JSON. An erased (all-zero) authority is `null`.
 */
export function anchorLegacyContent(program: string, account: SolanaAccount): IdlContent {
  if (account.owner !== program) throw new IdlUnreadable("The account is not owned by the program.")
  const data = dataOf(account, "account")
  if (
    data.length < ANCHOR_HEADER_BYTES ||
    !equalBytes(data.subarray(0, ANCHOR_ACCOUNT_DISCRIMINATOR.length), ANCHOR_ACCOUNT_DISCRIMINATOR)
  ) {
    throw new IdlUnreadable("The account is not an Anchor IDL account.")
  }
  const length = new DataView(data.buffer, data.byteOffset).getUint32(ANCHOR_LENGTH_OFFSET, true)
  if (length > data.length - ANCHOR_HEADER_BYTES) throw new IdlUnreadable("The account holds less data than it says.")
  const packed = data.subarray(ANCHOR_HEADER_BYTES, ANCHOR_HEADER_BYTES + length)
  return { text: textOf(inflateBounded(packed, "zlib"), "utf8"), authority: addressAt(data, ANCHOR_AUTHORITY_OFFSET) }
}
