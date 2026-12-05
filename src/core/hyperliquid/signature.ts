import { secp256k1 } from "@noble/curves/secp256k1.js"
import { bytesToHex } from "@noble/curves/utils.js"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { ToolError } from "../errors"
import { toChecksumAddress } from "../signer/derive"

/** A signature as the venue's request holds it: `r` and `s` as `0x` and 64 lower case hex digits, padded. */
export type VenueSignature = { r: string; s: string; v: 27 | 28 }

/** The bytes of `r`, of `s` and of a digest. */
const WORD_BYTES = 32

/** The recovery byte, then `r` and `s` of 32 bytes each: noble's `recovered` format. */
const RECOVERED_BYTES = 1 + 2 * WORD_BYTES

const WORD_PATTERN = /^0x[0-9a-f]{64}$/

/** The address bytes are the last 20 of the Keccak-256 of the public key. */
const ADDRESS_BYTES = 20

function refuse(problem: string): ToolError {
  return new ToolError("internal_error", `The venue signature ${problem}`)
}

/** The signature of noble's `recovered` format (the recovery bit, `r`, `s`) as the venue's request holds it. */
export function venueSignatureOf(recovered: Uint8Array): VenueSignature {
  if (recovered.length !== RECOVERED_BYTES || recovered[0] > 1) {
    throw refuse("is not a recoverable signature of 65 bytes.")
  }
  return {
    r: `0x${bytesToHex(recovered.subarray(1, 1 + WORD_BYTES))}`,
    s: `0x${bytesToHex(recovered.subarray(1 + WORD_BYTES))}`,
    v: recovered[0] === 0 ? 27 : 28,
  }
}

/**
 * The EIP-55 address that signed `digest` (32 bytes) with `signature`. A
 * signature that is malformed or recovers to no key is `internal_error`.
 */
export function recoverVenueSigner(digest: Uint8Array, signature: VenueSignature): string {
  if (digest.length !== WORD_BYTES) throw refuse(`is checked against a digest of ${digest.length} bytes, not 32.`)
  if (
    !WORD_PATTERN.test(signature.r) ||
    !WORD_PATTERN.test(signature.s) ||
    (signature.v !== 27 && signature.v !== 28)
  ) {
    throw refuse("is not an r and s of 0x and 64 lower case hex digits, and a v of 27 or 28.")
  }
  let publicKey: Uint8Array
  try {
    publicKey = new secp256k1.Signature(BigInt(signature.r), BigInt(signature.s), signature.v === 27 ? 0 : 1)
      .recoverPublicKey(digest)
      .toBytes(false)
  } catch {
    throw refuse("recovers no public key.")
  }
  return toChecksumAddress(keccak_256(publicKey.subarray(1)).subarray(-ADDRESS_BYTES))
}
