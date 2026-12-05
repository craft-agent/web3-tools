import { describe, expect, test } from "bun:test"
import { secp256k1 } from "@noble/curves/secp256k1.js"
import { bytesToHex } from "@noble/curves/utils.js"
import { addr, signTyped } from "micro-eth-signer"
import { isToolError } from "../errors"
import { recoverVenueSigner } from "./signature"
import type { VenueSignature } from "./signature"
import { typedDigest } from "./typed"
import type { TypedData, TypedField } from "./typed"

const ZERO_ADDRESS = `0x${"0".repeat(40)}`

/** A key made for the test: no key of anyone's is kept here. */
const SECRET = `0x${bytesToHex(secp256k1.utils.randomSecretKey())}`
const SIGNER = addr.fromPrivateKey(SECRET)

/** The `r || s || v` of the library's signature, as the venue's request holds it. */
function venueSignature(signature: string): VenueSignature {
  const digits = signature.slice(2)
  return {
    r: `0x${digits.slice(0, 64)}`,
    s: `0x${digits.slice(64, 128)}`,
    v: Number.parseInt(digits.slice(128), 16) as 27 | 28,
  }
}

const AGENT_FIELDS: TypedField[] = [
  { name: "source", type: "string" },
  { name: "connectionId", type: "bytes32" },
]

const EVERY_FIELDS: TypedField[] = [
  { name: "text", type: "string" },
  { name: "flag", type: "bool" },
  { name: "small", type: "uint32" },
  { name: "medium", type: "uint64" },
  { name: "large", type: "uint256" },
  { name: "owner", type: "address" },
  { name: "blob", type: "bytes" },
  { name: "word", type: "bytes32" },
]

const EVERY_MESSAGE = {
  text: "héllo",
  flag: true,
  small: 0xffffffff,
  medium: 2n ** 64n - 1n,
  large: 2n ** 256n - 1n,
  owner: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  blob: "0xdeadbeef",
  word: `0x${"ab".repeat(32)}`,
}

const EVERY: TypedData = {
  domain: { name: "Test", version: "2", chainId: 42 },
  primaryType: "Every",
  fields: EVERY_FIELDS,
  message: EVERY_MESSAGE,
}

/** The library's own digest-and-sign of the same struct, for the types it accepts, recovered with ours. */
function recoverByLibrary(typed: TypedData, types: Record<string, TypedField[]>): string {
  const signature = signTyped(
    {
      types,
      primaryType: typed.primaryType,
      domain: { ...typed.domain, chainId: BigInt(typed.domain.chainId), verifyingContract: ZERO_ADDRESS },
      message: typed.message,
    } as never,
    SECRET,
  )
  return recoverVenueSigner(typedDigest(typed), venueSignature(signature))
}

describe("the digest agrees with an independent implementation", () => {
  test("the L1 action's Agent struct, on both sources", () => {
    for (const source of ["a", "b"]) {
      const typed: TypedData = {
        domain: { name: "Exchange", version: "1", chainId: 1337 },
        primaryType: "Agent",
        fields: AGENT_FIELDS,
        message: { source, connectionId: `0x${"11".repeat(32)}` },
      }
      expect(recoverByLibrary(typed, { Agent: AGENT_FIELDS })).toBe(SIGNER)
    }
  })

  test("a made-up struct with every field type", () => {
    expect(recoverByLibrary(EVERY, { Every: EVERY_FIELDS })).toBe(SIGNER)
  })

  test("the smallest values and an empty string and bytes", () => {
    const typed: TypedData = {
      ...EVERY,
      message: { ...EVERY_MESSAGE, text: "", flag: false, small: 0, medium: 0, large: 0n, blob: "0x" },
    }
    expect(recoverByLibrary(typed, { Every: EVERY_FIELDS })).toBe(SIGNER)
  })

  test("a number and a bigint of one value, and an address in any case, give one digest", () => {
    const first = typedDigest({ ...EVERY, message: { ...EVERY_MESSAGE, small: 7, medium: 7n } })
    const second = typedDigest({
      ...EVERY,
      message: { ...EVERY_MESSAGE, small: 7n, medium: 7, owner: EVERY_MESSAGE.owner.toLowerCase() },
    })
    expect(bytesToHex(first)).toBe(bytesToHex(second))
    expect(first).toHaveLength(32)
  })

  test("a changed value, type or domain changes the digest", () => {
    const base = bytesToHex(typedDigest(EVERY))
    expect(bytesToHex(typedDigest({ ...EVERY, message: { ...EVERY_MESSAGE, small: 1 } }))).not.toBe(base)
    expect(bytesToHex(typedDigest({ ...EVERY, primaryType: "Other" }))).not.toBe(base)
    expect(bytesToHex(typedDigest({ ...EVERY, domain: { ...EVERY.domain, chainId: 43 } }))).not.toBe(base)
  })
})

describe("what cannot be signed", () => {
  const refused: [string, Partial<Record<string, unknown>>][] = [
    ["a missing value", { text: undefined }],
    ["a string that is a number", { text: 1 }],
    ["a bool that is a string", { flag: "true" }],
    ["a negative uint32", { small: -1 }],
    ["a uint32 of 2^32", { small: 2 ** 32 }],
    ["a uint64 of 2^64", { medium: 2n ** 64n }],
    ["a uint256 of 2^256", { large: 2n ** 256n }],
    ["a uint that is a float", { small: 1.5 }],
    ["a uint that is an unsafe number", { large: 2 ** 53 }],
    ["a uint that is a string", { medium: "7" }],
    ["an address of 39 digits", { owner: `0x${"1".repeat(39)}` }],
    ["an address with no 0x", { owner: "1".repeat(40) }],
    ["bytes of an odd length", { blob: "0xabc" }],
    ["bytes that are not hex", { blob: "0xzz" }],
    ["a bytes32 of 31 bytes", { word: `0x${"ab".repeat(31)}` }],
    ["a bytes32 of 33 bytes", { word: `0x${"ab".repeat(33)}` }],
    ["a bytes32 that is an array", { word: new Uint8Array(32) }],
  ]

  test.each(refused)("%s is internal_error", (_name, change) => {
    try {
      typedDigest({ ...EVERY, message: { ...EVERY_MESSAGE, ...change } })
    } catch (error) {
      expect(isToolError(error) && error.code).toBe("internal_error")
      return
    }
    throw new Error("the digest was made")
  })

  test("a value for a field the struct does not have is internal_error", () => {
    expect(() => typedDigest({ ...EVERY, message: { ...EVERY_MESSAGE, extra: "x" } })).toThrow(/not a field/)
  })

  test("a field of a type that is not supported is internal_error", () => {
    const fields = [{ name: "x", type: "int8" }] as unknown as TypedField[]
    expect(() => typedDigest({ ...EVERY, fields, message: { x: 1 } })).toThrow(/not supported/)
  })

  test("a message that is missing a field names it", () => {
    const { text: _text, ...rest } = EVERY_MESSAGE
    expect(() => typedDigest({ ...EVERY, message: rest })).toThrow(/no value for "text"/)
  })
})
