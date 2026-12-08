import { describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { resolveKeys, tableOutcome, type TableOutcome } from "./lookup"
import type { DecodedMessage } from "./message.decode"
import { hashOf } from "./message.decode.fixtures"
import type { SolanaAccount } from "./reads"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { addLookupTable, lookupTableData } from "./testing.cluster.accounts"

const PAYER = testAddress(1)
const TABLE = testAddress(2)
const OTHER = testAddress(3)
const ENTRIES = [testAddress(10), testAddress(11), testAddress(12), testAddress(13)]

function accountOf(data: Uint8Array, owner: string = SOLANA_PROGRAMS.addressLookupTableProgram): SolanaAccount {
  return { lamports: 1n, owner, executable: false, space: data.length, data }
}

function messageWith(lookups: DecodedMessage["lookups"]): DecodedMessage {
  return {
    version: "0",
    header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
    staticKeys: [PAYER, SOLANA_PROGRAMS.systemProgram],
    recentBlockhash: hashOf(1),
    instructions: [],
    lookups,
    config: null,
  }
}

function outcomes(entries: Record<string, TableOutcome>): Map<string, TableOutcome> {
  return new Map(Object.entries(entries))
}

describe("tableOutcome", () => {
  test("reads the addresses after the 56-byte header, and whether the table is deactivated", () => {
    expect(tableOutcome(accountOf(lookupTableData({ addresses: ENTRIES, authority: PAYER })))).toEqual({
      status: "read",
      addresses: ENTRIES,
      deactivated: false,
    })
    expect(tableOutcome(accountOf(lookupTableData({ addresses: [], deactivationSlot: 123n })))).toEqual({
      status: "read",
      addresses: [],
      deactivated: true,
    })
  })

  test("says a missing account is missing, one of another owner is not read as a table, and a malformed one is invalid", () => {
    expect(tableOutcome(null)).toEqual({ status: "missing" })
    expect(tableOutcome(accountOf(lookupTableData({ addresses: ENTRIES }), PAYER))).toEqual({
      status: "wrong_owner",
      owner: PAYER,
    })
    expect(tableOutcome(accountOf(new Uint8Array(10)))).toMatchObject({ status: "invalid" })
    expect(tableOutcome(accountOf(new Uint8Array(56)))).toMatchObject({
      status: "invalid",
      reason: "it is not an initialized table",
    })
    expect(tableOutcome(accountOf(new Uint8Array([...lookupTableData({ addresses: [] }), 1, 2, 3])))).toMatchObject({
      status: "invalid",
      reason: "its addresses are not whole 32-byte keys",
    })
  })

  test("reads the account the fake cluster holds as base64", () => {
    const cluster = new FakeSolanaCluster()
    addLookupTable(cluster, TABLE, { addresses: ENTRIES })
    const entry = cluster.entryAt(TABLE)

    expect(entry?.kind === "plain" && tableOutcome(accountOf(entry.data, entry.owner))).toMatchObject({
      status: "read",
    })
  })
})

describe("resolveKeys", () => {
  test("puts the static keys first, then the writable loaded accounts of every table, then the read only ones", () => {
    const message = messageWith([
      { table: TABLE, writableIndexes: [3], readonlyIndexes: [0] },
      { table: OTHER, writableIndexes: [1], readonlyIndexes: [2] },
    ])
    const tables = outcomes({
      [TABLE]: { status: "read", addresses: ENTRIES, deactivated: false },
      [OTHER]: { status: "read", addresses: [...ENTRIES].reverse(), deactivated: false },
    })

    const { keys, resolved, unresolved, notRead } = resolveKeys(message, tables)

    expect(keys.map(({ address }) => address)).toEqual([
      PAYER,
      SOLANA_PROGRAMS.systemProgram,
      ENTRIES[3],
      ENTRIES[2],
      ENTRIES[0],
      ENTRIES[1],
    ])
    expect(keys.slice(2).map(({ writable }) => writable)).toEqual([true, true, false, false])
    expect(keys.slice(2).every(({ signer }) => signer === false)).toBe(true)
    expect(keys[2].lookup).toEqual({ table: TABLE, index: 3 })
    expect([resolved, unresolved, notRead]).toEqual([4, 0, []])
  })

  test("gives the static keys their signer and writable flags from the header", () => {
    const message: DecodedMessage = {
      ...messageWith([]),
      header: { requiredSignatures: 2, readonlySigned: 1, readonlyUnsigned: 1 },
      staticKeys: [PAYER, OTHER, TABLE, SOLANA_PROGRAMS.systemProgram],
    }

    expect(resolveKeys(message, new Map()).keys.map(({ signer, writable }) => [signer, writable])).toEqual([
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ])
  })

  test("leaves the accounts of a missing table unresolved, with the table and index, and names the table", () => {
    const message = messageWith([{ table: TABLE, writableIndexes: [0], readonlyIndexes: [1, 2] }])

    const { keys, resolved, unresolved, notRead } = resolveKeys(message, outcomes({ [TABLE]: { status: "missing" } }))

    expect(keys.slice(2)).toEqual([
      { address: null, signer: false, writable: true, lookup: { table: TABLE, index: 0 } },
      { address: null, signer: false, writable: false, lookup: { table: TABLE, index: 1 } },
      { address: null, signer: false, writable: false, lookup: { table: TABLE, index: 2 } },
    ])
    expect([resolved, unresolved]).toEqual([0, 3])
    expect(notRead).toEqual([`The address lookup table ${TABLE} does not exist.`])
  })

  test("names a table of the wrong owner, an invalid one, one that failed and one never asked for", () => {
    const message = messageWith([
      { table: TABLE, writableIndexes: [0], readonlyIndexes: [] },
      { table: OTHER, writableIndexes: [0], readonlyIndexes: [] },
      { table: testAddress(4), writableIndexes: [0], readonlyIndexes: [] },
      { table: testAddress(5), writableIndexes: [0], readonlyIndexes: [] },
    ])
    const tables = outcomes({
      [TABLE]: { status: "wrong_owner", owner: PAYER },
      [OTHER]: { status: "invalid", reason: "it is short" },
      [testAddress(4)]: { status: "not_read", reason: "node down" },
    })

    const { notRead, unresolved } = resolveKeys(message, tables)

    expect(unresolved).toBe(4)
    expect(notRead[0]).toContain("not by the Address Lookup Table program")
    expect(notRead[1]).toContain("not a readable address lookup table: it is short")
    expect(notRead[2]).toContain("was not read: node down")
    expect(notRead[3]).toContain("was not read.")
  })

  test("resolves what is in range of a table and names the indexes that are out of it, once per table", () => {
    const message = messageWith([{ table: TABLE, writableIndexes: [1, 9], readonlyIndexes: [4, 0] }])

    const { keys, resolved, unresolved, notRead } = resolveKeys(
      message,
      outcomes({ [TABLE]: { status: "read", addresses: ENTRIES, deactivated: false } }),
    )

    expect(keys.slice(2).map(({ address }) => address)).toEqual([ENTRIES[1], null, null, ENTRIES[0]])
    expect([resolved, unresolved]).toEqual([2, 2])
    expect(notRead).toEqual([`The address lookup table ${TABLE} holds 4 addresses: indexes 9, 4 are out of range.`])
  })

  test("says index in the singular for one", () => {
    const message = messageWith([{ table: TABLE, writableIndexes: [7], readonlyIndexes: [] }])
    const { notRead } = resolveKeys(
      message,
      outcomes({ [TABLE]: { status: "read", addresses: ENTRIES, deactivated: false } }),
    )
    expect(notRead).toEqual([`The address lookup table ${TABLE} holds 4 addresses: index 7 is out of range.`])
  })
})
