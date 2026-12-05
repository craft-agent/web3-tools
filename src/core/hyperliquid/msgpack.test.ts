import { describe, expect, test } from "bun:test"
import { bytesToHex } from "@noble/curves/utils.js"
import { isToolError } from "../errors"
import { packMsgpack } from "./msgpack"
import type { MsgpackValue } from "./msgpack"

const hex = (value: MsgpackValue): string => bytesToHex(packMsgpack(value))

/** Made by `msgpack.packb` of the `msgpack` package for Python. */
const INTEGERS: [number, string][] = [
  [0, "00"],
  [127, "7f"],
  [128, "cc80"],
  [255, "ccff"],
  [256, "cd0100"],
  [65535, "cdffff"],
  [65536, "ce00010000"],
  [2 ** 32 - 1, "ceffffffff"],
  [2 ** 32, "cf0000000100000000"],
  [5000000000, "cf000000012a05f200"],
  [Number.MAX_SAFE_INTEGER, "cf001fffffffffffff"],
  [-1, "ff"],
  [-32, "e0"],
  [-33, "d0df"],
  [-128, "d080"],
  [-129, "d1ff7f"],
  [-32768, "d18000"],
  [-32769, "d2ffff7fff"],
  [-(2 ** 31), "d280000000"],
  [-(2 ** 31) - 1, "d3ffffffff7fffffff"],
  [Number.MIN_SAFE_INTEGER, "d3ffe0000000000001"],
]

describe("integers", () => {
  test.each(INTEGERS)("%d is %s, the smallest form that holds it", (value, expected) => {
    expect(hex(value)).toBe(expected)
  })

  test("negative zero is zero", () => {
    expect(hex(-0)).toBe("00")
  })
})

describe("booleans", () => {
  test("true and false are one byte", () => {
    expect(hex(true)).toBe("c3")
    expect(hex(false)).toBe("c2")
  })
})

describe("strings are sized by their UTF-8 bytes", () => {
  const sized = (length: number) => bytesToHex(packMsgpack("a".repeat(length)).subarray(0, 3))

  test("up to 31 bytes is a fixstr, then str8 up to 255, then str16", () => {
    expect(hex("")).toBe("a0")
    expect(sized(31)).toBe("bf6161")
    expect(sized(32)).toBe("d92061")
    expect(sized(255)).toBe("d9ff61")
    expect(sized(256)).toBe("da0100")
    expect(sized(65535)).toBe("daffff")
    for (const length of [31, 32, 255, 256, 65535]) {
      const head = length <= 31 ? 1 : length <= 255 ? 2 : 3
      expect(packMsgpack("a".repeat(length))).toHaveLength(head + length)
    }
  })

  test("a multi-byte character counts its bytes, not its letters", () => {
    expect(hex("é")).toBe("a2c3a9")
    expect(hex("€")).toBe("a3e282ac")
    expect(hex("😀")).toBe("a4f09f9880")
    expect(bytesToHex(packMsgpack("é".repeat(15) + "a").subarray(0, 3))).toBe("bfc3a9")
    expect(bytesToHex(packMsgpack("é".repeat(16)).subarray(0, 3))).toBe("d920c3")
    expect(bytesToHex(packMsgpack("é".repeat(127) + "a").subarray(0, 3))).toBe("d9ffc3")
    expect(bytesToHex(packMsgpack("é".repeat(128)).subarray(0, 4))).toBe("da0100c3")
  })
})

describe("arrays and maps", () => {
  /** `count` entries from `a`: each key a fixstr of one letter, and the value 0. */
  const letters = (count: number): { map: Record<string, number>; packed: string } => {
    const keys = Array.from({ length: count }, (_, index) => String.fromCharCode(97 + index))
    return {
      map: Object.fromEntries(keys.map((key) => [key, 0])),
      packed: keys.map((key) => `a1${bytesToHex(new TextEncoder().encode(key))}00`).join(""),
    }
  }

  test("an array of up to 15 is a fixarray, then array16", () => {
    expect(hex([])).toBe("90")
    expect(hex(Array(15).fill(0))).toBe(`9f${"00".repeat(15)}`)
    expect(hex(Array(16).fill(0))).toBe(`dc0010${"00".repeat(16)}`)
  })

  test("a map of up to 15 is a fixmap, then map16", () => {
    expect(hex({})).toBe("80")
    expect(hex(letters(15).map)).toBe(`8f${letters(15).packed}`)
    expect(hex(letters(16).map)).toBe(`de0010${letters(16).packed}`)
  })

  test("nesting follows the same rules, and a map keeps its keys in insertion order", () => {
    expect(hex({ b: 1, a: [true, false, "x", { k: -1 }] })).toBe("82a16201a16194c3c2a17881a16bff")
    expect(hex({ a: 1, b: 2 })).not.toBe(hex({ b: 2, a: 1 }))
    expect(hex({ b: 2, a: 1 })).toBe("82a16202a16101")
  })
})

describe("what cannot be packed", () => {
  const unpackable: [string, unknown][] = [
    ["a float", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["an unsafe integer", 2 ** 53],
    ["an unsafe negative integer", -(2 ** 53)],
    ["null", null],
    ["undefined", undefined],
    ["a bigint", 1n],
    ["a symbol", Symbol("x")],
    ["a function", () => 1],
    ["a binary", new Uint8Array([1])],
    ["a date", new Date(0)],
    ["a map", new Map()],
    ["undefined inside a map", { a: undefined }],
    ["null inside an array", [1, null]],
    ["a string of 65536 bytes", "a".repeat(65536)],
    ["an array of 65536", Array(65536).fill(0)],
    ["a key JavaScript would reorder", { b: 1, "1": 2 }],
    ["half a surrogate pair", "a\ud800"],
    ["the other half of one", "\udc00a"],
  ]

  test.each(unpackable)("%s is internal_error", (_name, value) => {
    try {
      packMsgpack(value as MsgpackValue)
    } catch (error) {
      expect(isToolError(error) && error.code).toBe("internal_error")
      return
    }
    throw new Error("the value was packed")
  })

  test("a whole surrogate pair is a character", () => {
    expect(hex("😀")).toBe("a4f09f9880")
    expect(hex("a😀b")).toBe("a6" + "61f09f988062")
  })

  test("a key with a leading zero or a sign is not reordered, so it is packed", () => {
    expect(hex({ "01": 0, "-1": 0 })).toBe("82a23031" + "00" + "a22d31" + "00")
  })
})
