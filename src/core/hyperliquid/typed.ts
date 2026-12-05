import { concatBytes, hexToBytes, numberToBytesBE } from "@noble/curves/utils.js"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { ToolError } from "../errors"
import { isEvmAddress } from "../evm/address"

/** The field types of the flat structs the venue has signed: nothing nested, no array. */
export type TypedFieldType = "string" | "bool" | "uint32" | "uint64" | "uint256" | "address" | "bytes" | "bytes32"

/** One field of a struct, in the order its type string lists it. */
export type TypedField = { readonly name: string; readonly type: TypedFieldType }

/** An EIP-712 struct with a flat set of fields, and the domain it is signed under. */
export type TypedData = {
  /** The domain's `verifyingContract` is always the zero address and it has no salt. */
  domain: { name: string; version: string; chainId: number | bigint }
  primaryType: string
  fields: readonly TypedField[]
  /** One value for each of `fields`, and no other: a number or bigint for a `uint`, `0x` and hex for `address` and `bytes`. */
  message: Readonly<Record<string, unknown>>
}

/** The type string of the domain, whose `verifyingContract` is always the zero address. */
const DOMAIN_FIELDS: readonly TypedField[] = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
]

const ZERO_ADDRESS = `0x${"0".repeat(40)}`

/** The bits of each unsigned integer type. */
const UINT_BITS: Readonly<Record<"uint32" | "uint64" | "uint256", bigint>> = { uint32: 32n, uint64: 64n, uint256: 256n }

/** The bytes of a word, and of a `bytes32`. */
const WORD_BYTES = 32

/** The bytes of an address, which a word holds right-aligned. */
const ADDRESS_BYTES = 20

/** The prefix EIP-712 puts before the domain separator and the struct hash. */
const EIP712_PREFIX = new Uint8Array([0x19, 0x01])

/** `0x` and whole bytes of hex digits, in any case. */
const BYTES_PATTERN = /^0x(?:[0-9a-fA-F]{2})*$/

function refuse(problem: string): ToolError {
  return new ToolError("internal_error", `The typed data cannot be signed: ${problem}`)
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function uintWord(value: bigint): Uint8Array {
  return numberToBytesBE(value, WORD_BYTES)
}

/** The 32-byte word of `value` as EIP-712 encodes a field of `field`'s type. */
function encodeField(field: TypedField, value: unknown): Uint8Array {
  const mistyped = (): ToolError => refuse(`the value of "${field.name}" is not a ${field.type}.`)
  switch (field.type) {
    case "string":
      if (typeof value !== "string") throw mistyped()
      return keccak_256(utf8(value))
    case "bool":
      if (typeof value !== "boolean") throw mistyped()
      return uintWord(value ? 1n : 0n)
    case "uint32":
    case "uint64":
    case "uint256": {
      const integer = typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : value
      if (typeof integer !== "bigint" || integer < 0n || integer >= 1n << UINT_BITS[field.type]) throw mistyped()
      return uintWord(integer)
    }
    case "address":
      if (typeof value !== "string" || !isEvmAddress(value)) throw mistyped()
      return concatBytes(new Uint8Array(WORD_BYTES - ADDRESS_BYTES), hexToBytes(value.slice(2)))
    case "bytes":
      if (typeof value !== "string" || !BYTES_PATTERN.test(value)) throw mistyped()
      return keccak_256(hexToBytes(value.slice(2)))
    case "bytes32":
      if (typeof value !== "string" || !BYTES_PATTERN.test(value) || value.length !== 2 + 2 * WORD_BYTES) {
        throw mistyped()
      }
      return hexToBytes(value.slice(2))
    default:
      throw refuse(`the type of "${field.name}" is not supported.`)
  }
}

/** `hashStruct`: the Keccak-256 of the type's hash and each field's word. */
function structHash(
  primaryType: string,
  fields: readonly TypedField[],
  values: Readonly<Record<string, unknown>>,
): Uint8Array {
  for (const name of Object.keys(values)) {
    if (!fields.some((field) => field.name === name)) throw refuse(`"${name}" is not a field of ${primaryType}.`)
  }
  const typeHash = keccak_256(utf8(`${primaryType}(${fields.map((field) => `${field.type} ${field.name}`).join(",")})`))
  const words = fields.map((field) => {
    if (!Object.hasOwn(values, field.name) || values[field.name] === undefined) {
      throw refuse(`${primaryType} has no value for "${field.name}".`)
    }
    return encodeField(field, values[field.name])
  })
  return keccak_256(concatBytes(typeHash, ...words))
}

/**
 * The 32 bytes EIP-712 has a wallet sign for `typed`: the Keccak-256 of
 * `0x1901`, the domain separator and the hash of the message. A value that is
 * missing, has no field, or is not of its field's type is `internal_error`.
 */
export function typedDigest(typed: TypedData): Uint8Array {
  const domain = structHash("EIP712Domain", DOMAIN_FIELDS, { ...typed.domain, verifyingContract: ZERO_ADDRESS })
  return keccak_256(concatBytes(EIP712_PREFIX, domain, structHash(typed.primaryType, typed.fields, typed.message)))
}
