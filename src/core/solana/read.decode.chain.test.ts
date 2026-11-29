import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { borsh, writeBorsh as w } from "./idl.borsh.fixtures"
import { idlCache } from "./idl.cache"
import { idlAddresses as idlOf } from "./idl.account"
import { CODAMA_IDL, DEPOSIT_DISCRIMINATOR, LEGACY_IDL, VAULT_IDL, VAULT_PROGRAM } from "./idl.fixtures"
import { hashOf, messageBytes, signatureOf, transactionBytes, type MessageParts } from "./message.decode.fixtures"
import { asBase64, decode } from "./read.decode.fixtures"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { addLookupTable } from "./testing.cluster.accounts"
import { addAnchorIdl, addProgramMetadataIdl } from "./testing.cluster.idl"

const PAYER = testAddress(1)
const TABLE = testAddress(20)
const VAULT_ACCOUNT = testAddress(21)
const SYSTEM = SOLANA_PROGRAMS.systemProgram

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
})

const DEPOSIT = borsh(
  Uint8Array.from(DEPOSIT_DISCRIMINATOR),
  w.u64(42n),
  w.string("rent"),
  w.u32(0),
  w.u8(0),
  w.u8(0),
  w.u16(1),
  w.pubkey(PAYER),
  w.f32(1),
  w.bool(false),
  new Uint8Array(4),
)

/**
 * A v0 transaction signed by the payer whose one instruction is a `deposit` of the vault program: the vault account
 * and the system program come from `TABLE` (indexes 0 and 1), the user is the payer.
 */
function vaultTransaction(overrides: Partial<MessageParts> = {}): string {
  const message = messageBytes({
    version: "0",
    header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
    staticKeys: [PAYER, VAULT_PROGRAM],
    recentBlockhash: hashOf(4),
    instructions: [{ programIndex: 1, accountIndexes: [2, 0, 3], data: DEPOSIT }],
    lookups: [{ table: TABLE, writableIndexes: [0], readonlyIndexes: [1] }],
    ...overrides,
  })
  return asBase64(transactionBytes([signatureOf(5)], message))
}

function withTable() {
  addLookupTable(cluster, TABLE, { addresses: [VAULT_ACCOUNT, SYSTEM] })
}

function withIdl() {
  addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(VAULT_IDL), authority: PAYER })
}

describe("decode of a v0 transaction", () => {
  test("resolves the lookup table and decodes the program's instruction with its IDL, all at one slot in one request", async () => {
    withTable()
    withIdl()

    const result = await decode(cluster, { transaction: vaultTransaction() })

    expect(result).toMatchObject({
      kind: "transaction",
      version: "0",
      signed: true,
      slot: { slot: "2000", slots: null },
      lookups: {
        tables: [{ address: TABLE, status: "read", addresses: 2, deactivated: false }],
        resolved: 2,
        unresolved: 0,
      },
      not_read: [],
    })
    expect(result.instructions).toEqual([
      {
        program: { address: VAULT_PROGRAM, name: "vault" },
        name: "deposit",
        args: {
          amount: 42,
          memo: "rent",
          tags: [],
          limit: null,
          kind: { variant: "Small" },
          config: { fee: 1, owner: PAYER, ratio: 1, active: false },
          salt: "0x00000000",
        },
        accounts: [
          { address: VAULT_ACCOUNT, role: "vault", signer: false, writable: true, lookup: { table: TABLE, index: 0 } },
          { address: PAYER, role: "user", signer: true, writable: true },
          {
            address: SYSTEM,
            role: "system_program",
            signer: false,
            writable: false,
            lookup: { table: TABLE, index: 1 },
          },
        ],
        source: "idl",
        idl: {
          source: "program_metadata",
          address: idlOf(VAULT_PROGRAM).programMetadata,
          format: "anchor",
          cached: false,
        },
        data_bytes: DEPOSIT.length,
      },
    ])
    expect(cluster.requestsOf("getMultipleAccounts")).toEqual([
      [
        [TABLE, idlOf(VAULT_PROGRAM).programMetadata, idlOf(VAULT_PROGRAM).anchorLegacy],
        { commitment: "confirmed", encoding: "base64" },
      ],
    ])
  })

  test("serves the IDL from the cache for the next call: only the table is read, and the instruction says so", async () => {
    withTable()
    withIdl()
    await decode(cluster, { transaction: vaultTransaction() })

    const again = await decode(cluster, { transaction: vaultTransaction() })

    expect(again.instructions[0]).toMatchObject({ source: "idl", idl: { cached: true } })
    expect(cluster.requestsOf("getMultipleAccounts").at(-1)?.[0]).toEqual([TABLE])
  })

  test("decodes with a legacy Anchor IDL when Program Metadata holds none", async () => {
    withTable()
    addAnchorIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(LEGACY_IDL), authority: PAYER })
    const data = borsh(Uint8Array.of(0x6f, 0x11, 0xb9, 0xfa, 0x3c, 0x7a, 0x26, 0xfe), w.string("me"), w.pubkey(PAYER))

    const result = await decode(cluster, {
      transaction: vaultTransaction({ instructions: [{ programIndex: 1, accountIndexes: [0, 2], data }] }),
    })

    expect(result.instructions[0]).toMatchObject({
      name: "initializeUser",
      source: "idl",
      idl: { source: "anchor_legacy", format: "anchor_pre_0_30" },
      args: { name: "me", owner: PAYER },
    })
    expect(result.instructions[0].accounts.map(({ role }) => role)).toEqual(["user", "authority"])
  })

  test("says an instruction the IDL names but whose arguments do not decode is an error, with the data", async () => {
    withTable()
    withIdl()
    const cut = DEPOSIT.subarray(0, 14)

    const result = await decode(cluster, {
      transaction: vaultTransaction({ instructions: [{ programIndex: 1, accountIndexes: [0], data: cut }] }),
    })

    expect(result.instructions[0]).toMatchObject({ name: "deposit", source: "idl", args: null })
    expect(result.instructions[0].error).toContain("do not decode")
    expect(result.instructions[0].data).toHaveLength(2 + cut.length * 2)
  })

  test("leaves an instruction no IDL instruction matches as unknown, and says so", async () => {
    withTable()
    withIdl()

    const result = await decode(cluster, {
      transaction: vaultTransaction({
        instructions: [{ programIndex: 1, accountIndexes: [0], data: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 1) }],
      }),
    })

    expect(result.instructions[0]).toMatchObject({ source: "unknown", name: null, program: { name: "vault" } })
    expect(result.instructions[0].note).toContain("discriminator")
    expect(result.not_read[0]).toContain("no instruction")
  })

  test("does not use a Codama IDL to decode and says so", async () => {
    withTable()
    addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(CODAMA_IDL), format: "none" })

    const result = await decode(cluster, { transaction: vaultTransaction() })

    expect(result.instructions[0]).toMatchObject({ source: "unknown", program: { name: "tinyProgram" } })
    expect(result.not_read.at(-1)).toContain("Codama")
  })

  test("names an IDL it could not read, never reading it as none", async () => {
    withTable()
    addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(VAULT_IDL), source: "url" })

    const result = await decode(cluster, { transaction: vaultTransaction() })

    expect(result.instructions[0].source).toBe("unknown")
    expect(result.not_read.at(-1)).toContain("its IDL was not read")
    expect(result.not_read.at(-1)).toContain("off-chain")
    expect(result.not_read.at(-1)).not.toContain("has no IDL")
  })

  test("looks up the IDLs of at most 8 programs, and names the rest as not read", async () => {
    const programs = Array.from({ length: 9 }, (_, index) => testAddress(100 + index))
    const bytes = messageBytes({
      header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 9 },
      staticKeys: [PAYER, ...programs],
      recentBlockhash: hashOf(1),
      instructions: programs.map((_, index) => ({
        programIndex: index + 1,
        accountIndexes: [0],
        data: Uint8Array.of(index),
      })),
    })

    const result = await decode(cluster, { transaction: asBase64(transactionBytes([signatureOf(1)], bytes)) })

    expect(cluster.requestsOf("getMultipleAccounts")[0][0]).toHaveLength(16)
    expect(result.not_read).toHaveLength(9)
    expect(result.not_read[8]).toContain("at most 8 programs")
    expect(result.not_read[0]).toContain("has no IDL")
  })
})

describe("decode when lookups fail", () => {
  test("names a missing table and leaves its accounts unresolved with the table and index", async () => {
    withIdl()

    const result = await decode(cluster, { transaction: vaultTransaction() })

    expect(result.lookups).toEqual({
      tables: [{ address: TABLE, status: "missing", addresses: null, deactivated: false }],
      resolved: 0,
      unresolved: 2,
    })
    expect(result.instructions[0].accounts[0]).toEqual({
      address: null,
      role: "vault",
      signer: false,
      writable: true,
      lookup: { table: TABLE, index: 0 },
    })
    expect(result.instructions[0].source).toBe("idl")
    expect(result.not_read).toEqual([`The address lookup table ${TABLE} does not exist.`])
  })

  test("names a table the wrong program owns, and an index out of its range", async () => {
    cluster.setAccount(TABLE, { owner: SOLANA_PROGRAMS.tokenProgram, data: new Uint8Array(100) })
    const wrongOwner = await decode(cluster, { transaction: vaultTransaction() })
    expect(wrongOwner.lookups.tables[0].status).toBe("wrong_owner")
    expect(wrongOwner.not_read[0]).toContain("not by the Address Lookup Table program")

    addLookupTable(cluster, TABLE, { addresses: [VAULT_ACCOUNT] })
    const short = await decode(cluster, { transaction: vaultTransaction() })
    expect(short.lookups).toMatchObject({ resolved: 1, unresolved: 1 })
    expect(short.not_read[0]).toBe(`The address lookup table ${TABLE} holds 1 addresses: index 1 is out of range.`)
    expect(short.instructions[0].accounts[2]).toMatchObject({ address: null, lookup: { table: TABLE, index: 1 } })
  })

  test("names every table and IDL a failed request carried as not read, with no slot, and caches nothing", async () => {
    withTable()
    withIdl()
    cluster.inject("getMultipleAccounts", { error: { code: -32005, message: "Node is unhealthy" } })

    const failed = await decode(cluster, { transaction: vaultTransaction() })

    expect(failed.slot).toBeNull()
    expect(failed.lookups).toEqual({
      tables: [{ address: TABLE, status: "not_read", addresses: null, deactivated: false }],
      resolved: 0,
      unresolved: 2,
    })
    expect(failed.instructions[0]).toMatchObject({ source: "unknown" })
    expect(failed.not_read.join("\n")).toContain("was not read: ")
    expect(failed.not_read.join("\n")).toContain("its IDL was not read: The read of its IDL accounts failed")
    expect(failed.not_read.join("\n")).not.toContain("has no IDL")

    const later = await decode(cluster, { transaction: vaultTransaction() })
    expect(later.instructions[0]).toMatchObject({ source: "idl", name: "deposit", idl: { cached: false } })
    expect(later.not_read).toEqual([])
  })

  test("decodes a bare instruction with its program's IDL, and names the program when none is found", async () => {
    withIdl()
    const found = await decode(cluster, {
      data: `0x${Buffer.from(DEPOSIT).toString("hex")}`,
      program: VAULT_PROGRAM,
      accounts: [VAULT_ACCOUNT, PAYER],
    })

    expect(found.instructions[0]).toMatchObject({ name: "deposit", source: "idl", args: { amount: 42 } })
    expect(found.instructions[0].accounts.map(({ role }) => role)).toEqual(["vault", "user"])
    expect(found.slot).toEqual({ slot: "2000", slots: null })

    const missing = await decode(cluster, { data: "0x01", program: testAddress(30) })
    expect(missing.instructions[0].source).toBe("unknown")
    expect(missing.not_read[0]).toContain("has no IDL")
  })
})
