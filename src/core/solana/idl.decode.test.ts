import { describe, expect, test } from "bun:test"
import { borsh, writeBorsh as w } from "./idl.borsh.fixtures"
import { decodeWithIdl } from "./idl.decode"
import { CLOSE_DISCRIMINATOR, DEPOSIT_DISCRIMINATOR, LEGACY_IDL, VAULT_IDL } from "./idl.fixtures"
import { parseIdlText } from "./idl.parse"
import type { AnchorIdl } from "./idl.types"
import { testAddress } from "./testing"

const vault = parseIdlText(JSON.stringify(VAULT_IDL)) as AnchorIdl
const OWNER = testAddress(71)

/** The data of the sample `deposit`: one of each kind of argument. */
function depositData(amount = 1_500_000_000n, memo = "rent") {
  return borsh(
    Uint8Array.from(DEPOSIT_DISCRIMINATOR),
    w.u64(amount),
    w.string(memo),
    w.u32(2),
    w.string("a"),
    w.string("b"),
    w.bool(true),
    w.u128(2n ** 100n),
    w.u8(1),
    w.u32(77),
    w.u16(30),
    w.pubkey(OWNER),
    w.f32(0.5),
    w.bool(true),
    Uint8Array.of(0xde, 0xad, 0xbe, 0xef),
  )
}

describe("decodeWithIdl", () => {
  test("matches the discriminator, names the instruction and decodes its arguments, nested types, option and enum included", () => {
    const decoded = decodeWithIdl(vault, depositData())

    expect(decoded?.name).toBe("deposit")
    expect(decoded?.error).toBeUndefined()
    expect(decoded?.args).toEqual({
      amount: 1_500_000_000,
      memo: "rent",
      tags: ["a", "b"],
      limit: "1267650600228229401496703205376",
      kind: { variant: "Big", fields: { size: 77 } },
      config: { fee: 30, owner: OWNER, ratio: 0.5, active: true },
      salt: "0xdeadbeef",
    })
    expect(decoded?.roles.map(({ name }) => name)).toEqual(["vault", "user", "system_program"])
  })

  test("gives the roles of nested account groups flattened, for an instruction with no arguments", () => {
    const decoded = decodeWithIdl(vault, Uint8Array.from(CLOSE_DISCRIMINATOR))

    expect(decoded).toMatchObject({ name: "close", args: {}, trailing: 0 })
    expect(decoded?.roles.map(({ name }) => name)).toEqual(["vault", "authority.owner", "authority.recipient"])
  })

  test("is undefined for data no discriminator starts", () => {
    expect(decodeWithIdl(vault, Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 1))).toBeUndefined()
    expect(decodeWithIdl(vault, Uint8Array.of(1, 2, 3))).toBeUndefined()
    expect(decodeWithIdl(vault, new Uint8Array())).toBeUndefined()
  })

  test("says what is wrong with arguments that do not decode, and never throws", () => {
    const cut = depositData().subarray(0, 20)

    expect(decodeWithIdl(vault, cut)).toMatchObject({
      name: "deposit",
      args: null,
      error: expect.stringContaining("do not decode"),
    })
  })

  test("counts bytes left after the arguments", () => {
    expect(decodeWithIdl(vault, borsh(Uint8Array.from(CLOSE_DISCRIMINATOR), Uint8Array.of(1, 2)))?.trailing).toBe(2)
  })

  test("takes the longest discriminator when two match, and discriminators of one byte", () => {
    const idl = parseIdlText(
      JSON.stringify({
        instructions: [
          { name: "short", discriminator: [7], args: [{ name: "x", type: "u8" }] },
          { name: "long", discriminator: [7, 8], args: [] },
        ],
      }),
    ) as AnchorIdl

    expect(decodeWithIdl(idl, Uint8Array.of(7, 9))).toMatchObject({ name: "short", args: { x: 9 } })
    expect(decodeWithIdl(idl, Uint8Array.of(7, 8))?.name).toBe("long")
  })

  test("decodes with an IDL from before 0.30 through the derived discriminator", () => {
    const legacy = parseIdlText(JSON.stringify(LEGACY_IDL)) as AnchorIdl
    const data = borsh(Uint8Array.of(0x6f, 0x11, 0xb9, 0xfa, 0x3c, 0x7a, 0x26, 0xfe), w.string("me"), w.pubkey(OWNER))

    expect(decodeWithIdl(legacy, data)).toMatchObject({ name: "initializeUser", args: { name: "me", owner: OWNER } })
  })

  test("cuts a long string argument and names it", () => {
    const decoded = decodeWithIdl(vault, depositData(1n, "x".repeat(3000)))

    expect((decoded?.args?.memo as string).length).toBe(1024)
    expect(decoded?.truncated).toEqual([{ path: "memo", truncated_from: 3000 }])
  })
})
