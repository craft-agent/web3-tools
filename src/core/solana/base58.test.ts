import { describe, expect, test } from "bun:test"
import { base58 } from "@scure/base"
import { base58Bytes, CODEC_MAX_BASE58_CHARS, MAX_BASE58_CHARS } from "./base58"
import { encodeBase58, patternBytes } from "./base58.fixtures"

const CODEC_MAX_BYTES = 2048

/** Bytes that come to base58 text past the codec's limit. */
const LONG_BYTES = 3500

/** The most bytes of instruction data in a transaction's record: an inner instruction's. */
const INNER_DATA_BYTES = 10_240

describe("encodeBase58, the reference these tests use", () => {
  test("gives what the codec gives for the inputs the codec takes", () => {
    const inputs = [
      new Uint8Array(),
      new Uint8Array(1),
      new Uint8Array(40),
      Uint8Array.of(0, 0, 1, 2, 3),
      Uint8Array.of(255),
      patternBytes(1),
      patternBytes(32),
      patternBytes(64),
      patternBytes(1232),
      patternBytes(CODEC_MAX_BYTES),
      Uint8Array.of(...new Uint8Array(5), ...patternBytes(500)),
    ]

    for (const bytes of inputs) expect(encodeBase58(bytes)).toBe(base58.encode(bytes))
  })
})

describe("base58Bytes", () => {
  test("gives back the bytes for lengths on either side of the codec's limits and far past them", () => {
    for (const length of [0, 1, 32, 2047, 2048, 2049, 2998, 2999, 3000, 4096, INNER_DATA_BYTES]) {
      const bytes = patternBytes(length)
      expect(base58Bytes(encodeBase58(bytes))).toEqual(bytes)
    }
  })

  test("takes text of the codec's limit and text one character past it", () => {
    const atLimit = "2".repeat(CODEC_MAX_BASE58_CHARS)
    const past = "2".repeat(CODEC_MAX_BASE58_CHARS + 1)

    expect(base58Bytes(atLimit)).toEqual(base58.decode(atLimit))
    expect(base58Bytes(past).length).toBeGreaterThan(base58Bytes(atLimit).length)
    expect(encodeBase58(base58Bytes(past))).toBe(past)
  })

  test("keeps each leading zero byte, and has no extra one", () => {
    const leading = Uint8Array.of(...new Uint8Array(7), ...patternBytes(LONG_BYTES))

    expect(base58Bytes(encodeBase58(leading))).toEqual(leading)
    expect(base58Bytes(encodeBase58(new Uint8Array(LONG_BYTES)))).toEqual(new Uint8Array(LONG_BYTES))
    expect(base58Bytes(encodeBase58(Uint8Array.of(0, 0, 255, ...patternBytes(LONG_BYTES))))).toEqual(
      Uint8Array.of(0, 0, 255, ...patternBytes(LONG_BYTES)),
    )
  })

  test("reads the empty text as no bytes", () => {
    expect(base58Bytes("")).toEqual(new Uint8Array())
  })

  test("leaves the codec's own answers and errors for text it takes", () => {
    expect(base58Bytes("2UADLZxxVz8Efte2dR4zWkR4v2dDBwPUrwxEX8ddKiHb")).toEqual(
      base58.decode("2UADLZxxVz8Efte2dR4zWkR4v2dDBwPUrwxEX8ddKiHb"),
    )
    expect(() => base58Bytes("0OIl")).toThrow()
  })

  test("throws on a character outside the alphabet in long text", () => {
    const text = encodeBase58(patternBytes(LONG_BYTES))
    expect(text.length).toBeGreaterThan(4501)

    for (const bad of ["0", "O", "I", "l", "+", " ", "é"]) {
      expect(() => base58Bytes(text.slice(0, 4500) + bad + text.slice(4501))).toThrow()
    }
  })

  test("throws on text over the most it takes", () => {
    expect(() => base58Bytes("2".repeat(MAX_BASE58_CHARS + 1))).toThrow()
    expect(base58Bytes("2".repeat(MAX_BASE58_CHARS)).length).toBeGreaterThan(0)
  })

  test("takes the base58 of 10240 bytes of instruction data within the most it takes", () => {
    expect(encodeBase58(patternBytes(INNER_DATA_BYTES)).length).toBeLessThan(14_000)
  })
})
