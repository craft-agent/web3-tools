import { describe, expect, test } from "bun:test"
import { secp256k1 } from "@noble/curves/secp256k1.js"
import { bytesToHex } from "@noble/curves/utils.js"
import { addr } from "micro-eth-signer"
import { isToolError } from "../errors"
import { recoverVenueSigner, venueSignatureOf } from "./signature"
import type { VenueSignature } from "./signature"

const SECRET = secp256k1.utils.randomSecretKey()
const SIGNER = addr.fromPrivateKey(`0x${bytesToHex(SECRET)}`)
const DIGEST = new Uint8Array(32).fill(9)

function signed(): VenueSignature {
  return venueSignatureOf(secp256k1.sign(DIGEST, SECRET, { prehash: false, format: "recovered" }))
}

function code(work: () => unknown): string | false {
  try {
    work()
  } catch (error) {
    return isToolError(error) && error.code
  }
  return false
}

describe("venueSignatureOf", () => {
  test("writes r and s as 0x and 64 lower case hex digits, padded, and v as 27 or 28", () => {
    for (let round = 0; round < 16; round++) {
      const { r, s, v } = signed()
      expect(r).toMatch(/^0x[0-9a-f]{64}$/)
      expect(s).toMatch(/^0x[0-9a-f]{64}$/)
      expect([27, 28]).toContain(v)
    }
  })

  test("pads a short r and s with zeros, and takes the recovery bit as v - 27", () => {
    const bytes = new Uint8Array(65)
    bytes[0] = 1
    bytes[32] = 0x0a
    bytes[64] = 0xff
    expect(venueSignatureOf(bytes)).toEqual({ r: `0x${"00".repeat(31)}0a`, s: `0x${"00".repeat(31)}ff`, v: 28 })
  })

  test("refuses bytes that are not a recoverable signature", () => {
    expect(code(() => venueSignatureOf(new Uint8Array(64)))).toBe("internal_error")
    expect(code(() => venueSignatureOf(Uint8Array.of(2, ...new Uint8Array(64))))).toBe("internal_error")
  })
})

describe("recoverVenueSigner", () => {
  test("gives the EIP-55 address that signed, whichever the recovery bit is", () => {
    for (let round = 0; round < 16; round++) expect(recoverVenueSigner(DIGEST, signed())).toBe(SIGNER)
  })

  test("gives another address for another digest, and for the other recovery bit", () => {
    const signature = signed()
    expect(recoverVenueSigner(new Uint8Array(32).fill(8), signature)).not.toBe(SIGNER)
    expect(recoverVenueSigner(DIGEST, { ...signature, v: signature.v === 27 ? 28 : 27 })).not.toBe(SIGNER)
  })

  test("refuses a digest that is not 32 bytes, and a signature that is not as the venue writes it", () => {
    const signature = signed()
    const upper = { ...signature, r: `0x${signature.r.slice(2).toUpperCase()}` }
    const bad: [VenueSignature, Uint8Array][] = [
      [signature, new Uint8Array(31)],
      [{ ...signature, v: 29 as 27 }, DIGEST],
      [{ ...signature, v: 0 as 27 }, DIGEST],
      [{ ...signature, r: signature.r.slice(0, -2) }, DIGEST],
      [{ ...signature, s: signature.s.slice(2) }, DIGEST],
      [{ ...signature, s: `${signature.s}00` }, DIGEST],
      [{ ...signature, r: "" }, DIGEST],
      [{ ...signature, s: undefined as unknown as string }, DIGEST],
    ]
    for (const [badSignature, digest] of bad)
      expect(code(() => recoverVenueSigner(digest, badSignature))).toBe("internal_error")
    expect(code(() => recoverVenueSigner(DIGEST, upper))).toBe("internal_error")
  })

  test("refuses an r or an s of zero, and one past the curve's order", () => {
    const zero = `0x${"00".repeat(32)}`
    const beyond = `0x${secp256k1.Point.Fn.ORDER.toString(16).padStart(64, "0")}`
    const signature = signed()
    for (const change of [{ r: zero }, { s: zero }, { r: beyond }, { s: beyond }]) {
      expect(code(() => recoverVenueSigner(DIGEST, { ...signature, ...change }))).toBe("internal_error")
    }
  })
})
