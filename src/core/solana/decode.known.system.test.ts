import { describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { decodeKnown } from "./decode.known"
import { borsh, writeBorsh as w } from "./idl.borsh.fixtures"
import { systemTransfer } from "./instructions"
import { testAddress } from "./testing"

const SYSTEM = SOLANA_PROGRAMS.systemProgram
const OWNER = testAddress(1)
const BASE = testAddress(2)

/** System instruction data: the u32 tag, then bincode. */
function system(tag: number, ...fields: Uint8Array[]): Uint8Array {
  return borsh(w.u32(tag), ...fields)
}

/** A bincode string: a u64 length and the bytes. */
function seed(text: string): Uint8Array {
  return borsh(w.u64(BigInt(text.length)), new TextEncoder().encode(text))
}

describe("System program", () => {
  test("decodes the transfer the package builds, with the roles of its accounts", () => {
    const { data } = systemTransfer(testAddress(3), testAddress(4), 1_500_000_000n)

    const decoded = decodeKnown(SYSTEM, data)

    expect(decoded).toMatchObject({ name: "Transfer", args: { lamports: "1500000000" }, roles: ["from", "to"] })
    expect(decoded?.error).toBeUndefined()
    expect(decoded?.warning).toBeUndefined()
  })

  test("decodes CreateAccount and its seeded forms", () => {
    expect(decodeKnown(SYSTEM, system(0, w.u64(5n), w.u64(165n), w.pubkey(OWNER)))?.args).toEqual({
      lamports: "5",
      space: "165",
      owner: OWNER,
    })
    expect(
      decodeKnown(SYSTEM, system(3, w.pubkey(BASE), seed("vault"), w.u64(5n), w.u64(10n), w.pubkey(OWNER)))?.args,
    ).toEqual({
      base: BASE,
      seed: "vault",
      lamports: "5",
      space: "10",
      owner: OWNER,
    })
    expect(decodeKnown(SYSTEM, system(9, w.pubkey(BASE), seed("s"), w.u64(8n), w.pubkey(OWNER)))?.args).toEqual({
      base: BASE,
      seed: "s",
      space: "8",
      owner: OWNER,
    })
    expect(decodeKnown(SYSTEM, system(11, w.u64(7n), seed("from"), w.pubkey(OWNER)))?.args).toEqual({
      lamports: "7",
      from_seed: "from",
      from_owner: OWNER,
    })
  })

  test("decodes the nonce instructions and the rest by name", () => {
    expect(decodeKnown(SYSTEM, system(4))).toMatchObject({ name: "AdvanceNonceAccount", args: {} })
    expect(decodeKnown(SYSTEM, system(5, w.u64(9n)))).toMatchObject({
      name: "WithdrawNonceAccount",
      args: { lamports: "9" },
    })
    expect(decodeKnown(SYSTEM, system(6, w.pubkey(OWNER)))).toMatchObject({
      name: "InitializeNonceAccount",
      args: { authority: OWNER },
    })
    expect(decodeKnown(SYSTEM, system(8, w.u64(32n)))).toMatchObject({ name: "Allocate", args: { space: "32" } })
    expect(decodeKnown(SYSTEM, system(12))).toMatchObject({ name: "UpgradeNonceAccount" })
  })

  test("warns where an instruction hands over control: Assign, AssignWithSeed and AuthorizeNonceAccount", () => {
    const assign = decodeKnown(SYSTEM, system(1, w.pubkey(OWNER)))
    const assignWithSeed = decodeKnown(SYSTEM, system(10, w.pubkey(BASE), seed("s"), w.pubkey(OWNER)))
    const authorize = decodeKnown(SYSTEM, system(7, w.pubkey(OWNER)))

    expect(assign).toMatchObject({ name: "Assign", args: { owner: OWNER } })
    expect(assign?.warning).toContain("another program")
    expect(assignWithSeed?.warning).toContain("another program")
    expect(authorize).toMatchObject({ name: "AuthorizeNonceAccount", args: { new_authority: OWNER } })
    expect(authorize?.warning).toContain("nonce")
  })

  test("says what is wrong with data of the wrong length, with the name and no arguments, and never throws", () => {
    const short = decodeKnown(SYSTEM, system(2, new Uint8Array(5)))

    expect(short).toMatchObject({ name: "Transfer", args: null, roles: ["from", "to"] })
    expect(short?.error).toContain("lamports")
    expect(decodeKnown(SYSTEM, system(0, w.u64(1n)))?.error).toContain("space")
    expect(decodeKnown(SYSTEM, system(3, w.pubkey(BASE), w.u64(1000n)))?.error).toContain("the seed")
  })

  test("names bytes after the arguments in a note instead of refusing them", () => {
    const decoded = decodeKnown(SYSTEM, system(2, w.u64(1n), new Uint8Array(3)))

    expect(decoded?.args).toEqual({ lamports: "1" })
    expect(decoded?.note).toBe("3 bytes follow the arguments.")
  })

  test("refuses a seed that is not UTF-8 and cuts a long one", () => {
    const bad = system(10, w.pubkey(BASE), borsh(w.u64(2n), Uint8Array.of(0xff, 0xfe)), w.pubkey(OWNER))
    expect(decodeKnown(SYSTEM, bad)?.error).toContain("not UTF-8")
    const long = decodeKnown(SYSTEM, system(10, w.pubkey(BASE), seed("s".repeat(2000)), w.pubkey(OWNER)))
    expect((long?.args?.seed as string).length).toBe(1024)
    expect(long?.truncated).toEqual([{ path: "seed", truncated_from: 2000 }])
  })

  test("leaves a tag it does not know, data too short for a tag and another program to others", () => {
    expect(decodeKnown(SYSTEM, system(99))).toBeUndefined()
    expect(decodeKnown(SYSTEM, Uint8Array.of(2, 0))).toBeUndefined()
    expect(decodeKnown(testAddress(9), system(2, w.u64(1n)))).toBeUndefined()
  })
})
