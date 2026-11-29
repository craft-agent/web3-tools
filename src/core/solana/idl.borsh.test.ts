import { describe, expect, test } from "bun:test"
import { BorshError, decodeBorshArgs } from "./idl.borsh"
import { borsh, writeBorsh as w } from "./idl.borsh.fixtures"
import type { IdlField } from "./idl.types"
import { testAddress } from "./testing"

const NO_TYPES = new Map<string, unknown>()
const OWNER = testAddress(70)

function decode(fields: IdlField[], bytes: Uint8Array, types: Map<string, unknown> = NO_TYPES) {
  return decodeBorshArgs(fields, bytes, types)
}

function failure(fields: IdlField[], bytes: Uint8Array, types: Map<string, unknown> = NO_TYPES): string {
  try {
    decode(fields, bytes, types)
  } catch (error) {
    expect(error).toBeInstanceOf(BorshError)
    return (error as Error).message
  }
  throw new Error("the data decoded")
}

function one(type: unknown, bytes: Uint8Array, types: Map<string, unknown> = NO_TYPES) {
  return decode([{ name: "value", type }], bytes, types).args.value
}

describe("integers and primitives", () => {
  test("reads u8 to u64 and i8 to i64 as numbers", () => {
    const fields = ["u8", "u16", "u32", "u64", "i8", "i64"].map((type) => ({ name: type, type }))
    const bytes = borsh(w.u8(255), w.u16(65535), w.u32(4_294_967_295), w.u64(2n ** 53n - 1n), w.i8(-128), w.i64(-5n))

    expect(decode(fields, bytes).args).toEqual({
      u8: 255,
      u16: 65535,
      u32: 4_294_967_295,
      u64: 2 ** 53 - 1,
      i8: -128,
      i64: -5,
    })
  })

  test("gives an integer above 2^53 as a decimal string, and the largest u128 and smallest i64 in full", () => {
    expect(one("u64", w.u64(2n ** 53n))).toBe("9007199254740992")
    expect(one("u64", w.u64(2n ** 64n - 1n))).toBe("18446744073709551615")
    expect(one("u128", w.u128(2n ** 128n - 1n))).toBe("340282366920938463463374607431768211455")
    expect(one("i64", w.i64(-(2n ** 63n)))).toBe("-9223372036854775808")
    expect(one("i64", w.i64(-(2n ** 53n)))).toBe("-9007199254740992")
  })

  test("reads bool, f32, f64, string and pubkey, and a float that JSON cannot carry as text", () => {
    expect(one("bool", w.bool(true))).toBe(true)
    expect(one("f32", w.f32(1.5))).toBe(1.5)
    expect(one("f64", w.f64(-0.25))).toBe(-0.25)
    expect(one("f64", w.f64(Infinity))).toBe("Infinity")
    expect(one("string", w.string("héllo"))).toBe("héllo")
    expect(one("pubkey", w.pubkey(OWNER))).toBe(OWNER)
    expect(one("publicKey", w.pubkey(OWNER))).toBe(OWNER)
  })

  test("reads bytes, a u8 vec and a u8 array as 0x hex", () => {
    expect(one("bytes", borsh(w.u32(3), Uint8Array.of(1, 2, 255)))).toBe("0x0102ff")
    expect(one({ vec: "u8" }, borsh(w.u32(2), Uint8Array.of(7, 8)))).toBe("0x0708")
    expect(one({ array: ["u8", 3] }, Uint8Array.of(9, 10, 11))).toBe("0x090a0b")
  })
})

describe("composite types", () => {
  test("reads vec, option, coption and fixed arrays of other types", () => {
    expect(one({ vec: "u16" }, borsh(w.u32(2), w.u16(1), w.u16(2)))).toEqual([1, 2])
    expect(one({ option: "u8" }, borsh(w.bool(true), w.u8(5)))).toBe(5)
    expect(one({ option: "u8" }, w.bool(false))).toBeNull()
    expect(one({ coption: "u8" }, borsh(w.u32(1), w.u8(5)))).toBe(5)
    expect(one({ coption: "u8" }, w.u32(0))).toBeNull()
    expect(one({ array: ["u16", 2] }, borsh(w.u16(3), w.u16(4)))).toEqual([3, 4])
  })

  test("reads structs by field name, tuple structs as lists and structs inside vecs and options", () => {
    const types = new Map<string, unknown>([
      [
        "Point",
        {
          kind: "struct",
          fields: [
            { name: "x", type: "u8" },
            { name: "y", type: "u8" },
          ],
        },
      ],
      ["Pair", { kind: "struct", fields: ["u8", "bool"] }],
      ["Empty", { kind: "struct" }],
    ])

    expect(one({ defined: { name: "Point" } }, Uint8Array.of(1, 2), types)).toEqual({ x: 1, y: 2 })
    expect(one({ defined: "Pair" }, Uint8Array.of(7, 1), types)).toEqual([7, true])
    expect(one({ defined: "Empty" }, new Uint8Array(), types)).toEqual({})
    expect(
      one(
        { vec: { option: { defined: "Point" } } },
        borsh(w.u32(2), w.bool(true), Uint8Array.of(3, 4), w.bool(false)),
        types,
      ),
    ).toEqual([{ x: 3, y: 4 }, null])
  })

  test("reads enums: unit variants, named fields and tuple fields, and a type alias", () => {
    const types = new Map<string, unknown>([
      [
        "Kind",
        {
          kind: "enum",
          variants: [
            { name: "Small" },
            { name: "Big", fields: [{ name: "size", type: "u32" }] },
            { name: "Pair", fields: ["u8", "i8"] },
          ],
        },
      ],
      ["Alias", { kind: "type", alias: "u16" }],
    ])

    expect(one({ defined: "Kind" }, w.u8(0), types)).toEqual({ variant: "Small" })
    expect(one({ defined: "Kind" }, borsh(w.u8(1), w.u32(9)), types)).toEqual({ variant: "Big", fields: { size: 9 } })
    expect(one({ defined: "Kind" }, borsh(w.u8(2), w.u8(1), w.i8(-1)), types)).toEqual({
      variant: "Pair",
      fields: [1, -1],
    })
    expect(one({ defined: "Alias" }, w.u16(500), types)).toBe(500)
  })

  test("keeps a field named __proto__ as an own key", () => {
    const types = new Map<string, unknown>([["Odd", { kind: "struct", fields: [{ name: "__proto__", type: "u8" }] }]])
    const value = one({ defined: "Odd" }, Uint8Array.of(1), types) as Record<string, unknown>
    expect(Object.keys(value)).toEqual(["__proto__"])
  })
})

describe("what is cut and what is counted", () => {
  test("cuts a string and bytes over 1024 bytes and names where, nested ones by path", () => {
    const long = "é".repeat(600)
    const types = new Map<string, unknown>([["Note", { kind: "struct", fields: [{ name: "text", type: "string" }] }]])
    const { args, truncated } = decode(
      [
        { name: "memo", type: "string" },
        { name: "raw", type: "bytes" },
        { name: "notes", type: { vec: { defined: "Note" } } },
      ],
      borsh(w.string(long), w.u32(2000), new Uint8Array(2000), w.u32(1), w.string(long)),
      types,
    )

    expect((args.memo as string).length).toBe(512)
    expect((args.raw as string).length).toBe(2 + 2048)
    expect(truncated).toEqual([
      { path: "memo", truncated_from: 1200 },
      { path: "raw", truncated_from: 2000 },
      { path: "notes[0].text", truncated_from: 1200 },
    ])
  })

  test("counts the bytes left after the last argument", () => {
    expect(decode([{ name: "a", type: "u8" }], Uint8Array.of(1, 2, 3)).trailing).toBe(2)
  })
})

describe("data that does not decode", () => {
  test("says where the data ends early, with a bad bool, option tag or string, and for a variant that is not there", () => {
    expect(failure([{ name: "a", type: "u64" }], Uint8Array.of(1, 2, 3))).toContain("u64 needs 8 bytes")
    expect(failure([{ name: "a", type: "bool" }], Uint8Array.of(2))).toContain("not 0 or 1")
    expect(failure([{ name: "a", type: { option: "u8" } }], Uint8Array.of(9))).toContain("not 0 or 1")
    expect(failure([{ name: "a", type: "string" }], w.rawString(Uint8Array.of(0xff, 0xfe)))).toContain("not UTF-8")
    expect(failure([{ name: "a", type: "string" }], borsh(w.u32(50), Uint8Array.of(1)))).toContain(
      "a string needs 50 bytes",
    )
    const types = new Map<string, unknown>([["E", { kind: "enum", variants: [{ name: "A" }] }]])
    expect(failure([{ name: "a", type: { defined: "E" } }], Uint8Array.of(3), types)).toContain("no variant 3")
  })

  test("says which type is not decoded: unknown, undefined, generic, hash maps and the like", () => {
    expect(failure([{ name: "a", type: "u7" }], Uint8Array.of(1))).toContain("u7 is not decoded")
    expect(failure([{ name: "a", type: { defined: "Nope" } }], Uint8Array.of(1))).toContain("not defined in the IDL")
    expect(
      failure(
        [{ name: "a", type: { defined: { name: "G", generics: [{ kind: "type", type: "u8" }] } } }],
        Uint8Array.of(1),
        new Map([["G", { kind: "struct" }]]),
      ),
    ).toContain("generic")
    expect(failure([{ name: "a", type: { hashMap: ["u8", "u8"] } }], Uint8Array.of(1))).toContain(
      "not one this decodes",
    )
    expect(failure([{ name: "a", type: { array: ["u8", { generic: "N" }] } }], Uint8Array.of(1))).toContain(
      "not one this decodes",
    )
  })

  test("bounds the work: a vec of a billion empty structs, a recursive type and a huge fixed array", () => {
    const types = new Map<string, unknown>([
      ["Unit", { kind: "struct" }],
      ["Loop", { kind: "struct", fields: [{ name: "next", type: { defined: "Loop" } }] }],
    ])
    expect(failure([{ name: "a", type: { vec: { defined: "Unit" } } }], w.u32(1_000_000_000), types)).toContain(
      "more than 10000 values",
    )
    expect(failure([{ name: "a", type: { defined: "Loop" } }], new Uint8Array(10), types)).toContain(
      "nest deeper than 24",
    )
    expect(failure([{ name: "a", type: { array: ["u8", 4_000_000_000] } }], new Uint8Array(10))).toContain(
      "needs 4000000000 bytes",
    )
    expect(failure([{ name: "a", type: { array: ["u16", 4_000_000_000] } }], new Uint8Array(30_000))).toContain(
      "more than 10000 values",
    )
  })
})
