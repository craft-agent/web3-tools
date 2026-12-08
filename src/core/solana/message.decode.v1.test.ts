import { describe, expect, test } from "bun:test"
import { base58, base64 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { isToolError } from "../errors"
import { SOLANA_ADDRESS_BYTES } from "./address"
import { SIGNATURE_BYTES } from "./message"
import type { MessageConfig } from "./message.decode"
import { hashOf, signatureOf, versionOneBytes, type VersionOneParts } from "./message.decode.fixtures"
import { decodeSerialized } from "./message.decode.serialized"
import { LANDED_VERSION_ONE, type LandedVersionOne } from "./message.decode.v1.fixtures"
import { MAX_VERSION_ONE_BYTES, VERSION_ONE_BYTE } from "./message.decode.v1"
import { testAddress } from "./testing"

const PAYER = testAddress(1)
const OTHER = testAddress(2)

const PARTS: VersionOneParts = {
  header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
  staticKeys: [PAYER, OTHER, SOLANA_PROGRAMS.systemProgram],
  recentBlockhash: hashOf(5),
  instructions: [
    { programIndex: 2, accountIndexes: [0, 1], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) },
    { programIndex: 2, accountIndexes: [1], data: new Uint8Array() },
  ],
}

const NO_CONFIG: MessageConfig = { priorityFee: null, unitLimit: null, loadedAccountsDataBytes: null, heapBytes: null }

/** The bytes of a message before its addresses: the version, the header, the mask, the blockhash and the two counts. */
const ADDRESSES_AT = 1 + 3 + 4 + SOLANA_ADDRESS_BYTES + 1 + 1

function refusal(work: () => unknown): string {
  try {
    work()
  } catch (error) {
    expect(isToolError(error) && error.code).toBe("invalid_argument")
    return (error as Error).message
  }
  throw new Error("the call did not refuse")
}

function refusalOf(parts: Partial<VersionOneParts>): string {
  return refusal(() => decodeSerialized(versionOneBytes({ ...PARTS, ...parts })))
}

function refusalOfBytes(bytes: Uint8Array): string {
  return refusal(() => decodeSerialized(bytes))
}

function keys(count: number): string[] {
  return Array.from({ length: count }, (_, index) => testAddress(index + 1))
}

function configOf({ transactionConfig }: LandedVersionOne["message"]): MessageConfig {
  const { priorityFee, computeUnitLimit, loadedAccountsDataSizeLimit, heapSize } = transactionConfig
  return {
    priorityFee: priorityFee === null ? null : BigInt(priorityFee),
    unitLimit: computeUnitLimit,
    loadedAccountsDataBytes: loadedAccountsDataSizeLimit,
    heapBytes: heapSize,
  }
}

function landedMessage(landed: LandedVersionOne) {
  const { accountKeys, header, recentBlockhash, instructions } = landed.message
  return {
    version: "1",
    header: {
      requiredSignatures: header.numRequiredSignatures,
      readonlySigned: header.numReadonlySignedAccounts,
      readonlyUnsigned: header.numReadonlyUnsignedAccounts,
    },
    staticKeys: accountKeys,
    recentBlockhash,
    instructions: instructions.map(({ programIdIndex, accounts, data }) => ({
      programIndex: programIdIndex,
      accountIndexes: accounts,
      data: base58.decode(data),
    })),
    lookups: [],
    config: configOf(landed.message),
  }
}

describe("decodeSerialized of a version 1 transaction that landed on mainnet", () => {
  for (const landed of LANDED_VERSION_ONE) {
    const bytes = base64.decode(landed.base64)
    const withoutSignatures = bytes.subarray(0, bytes.length - landed.signatures * SIGNATURE_BYTES)

    describe(landed.name, () => {
      test("reads what the node's own record says: header, addresses, blockhash, instructions and configuration", () => {
        const decoded = decodeSerialized(bytes)

        expect(decoded.message).toEqual(landedMessage(landed) as never)
        expect(decoded.signed).toEqual(Array.from({ length: landed.signatures }, () => true))
      })

      test("reads the same bytes cut before the signatures as a bare message", () => {
        const decoded = decodeSerialized(withoutSignatures)

        expect(decoded.signed).toEqual([])
        expect(decoded.message).toEqual(landedMessage(landed) as never)
      })

      test("says signatures that are all zeros are not signed", () => {
        const unsigned = Uint8Array.from(bytes)
        unsigned.fill(0, withoutSignatures.length)

        expect(decodeSerialized(unsigned).signed).toEqual(Array.from({ length: landed.signatures }, () => false))
      })
    })
  }
})

describe("decodeSerialized of a version 1 message built by hand", () => {
  const every: MessageConfig = {
    priorityFee: 2n ** 40n + 7n,
    unitLimit: 1_400_000,
    loadedAccountsDataBytes: 65_536,
    heapBytes: 262_144,
  }
  const cases: [string, Partial<MessageConfig>][] = [
    ["no configuration", {}],
    ["a priority fee alone", { priorityFee: 2n ** 63n + 1n }],
    ["a unit limit alone", { unitLimit: 200_000 }],
    ["a loaded accounts data size limit alone", { loadedAccountsDataBytes: 1_048_576 }],
    ["a heap size alone", { heapBytes: 32_768 }],
    ["every field", every],
  ]

  for (const [name, config] of cases) {
    test(`round-trips ${name}`, () => {
      const decoded = decodeSerialized(versionOneBytes({ ...PARTS, config }))

      expect(decoded.signed).toEqual([])
      expect(decoded.message).toEqual({
        version: "1",
        header: PARTS.header,
        staticKeys: PARTS.staticKeys as string[],
        recentBlockhash: PARTS.recentBlockhash,
        instructions: PARTS.instructions as never,
        lookups: [],
        config: { ...NO_CONFIG, ...config },
      })
    })
  }

  test("round-trips a message with no instructions", () => {
    const decoded = decodeSerialized(versionOneBytes({ ...PARTS, instructions: [] }))

    expect(decoded.message.instructions).toEqual([])
    expect(decoded.message.staticKeys).toEqual(PARTS.staticKeys as string[])
  })

  test("reads a priority fee of zero as set", () => {
    expect(decodeSerialized(versionOneBytes({ ...PARTS, config: { priorityFee: 0n } })).message.config).toEqual({
      ...NO_CONFIG,
      priorityFee: 0n,
    })
  })

  test("reads the signatures after the message, and whether each is not all zeros", () => {
    const parts: VersionOneParts = {
      ...PARTS,
      header: { requiredSignatures: 2, readonlySigned: 0, readonlyUnsigned: 1 },
      signatures: [signatureOf(0), signatureOf(9)],
    }

    expect(decodeSerialized(versionOneBytes(parts)).signed).toEqual([false, true])
  })

  test("takes a message of exactly 4096 bytes", () => {
    const data = new Uint8Array(MAX_VERSION_ONE_BYTES - versionOneBytes({ ...PARTS, instructions: [] }).length - 4 - 1)
    const instructions = [{ programIndex: 2, accountIndexes: [0], data }]
    const bytes = versionOneBytes({ ...PARTS, instructions })

    expect(bytes.length).toBe(MAX_VERSION_ONE_BYTES)
    expect(decodeSerialized(bytes).message.instructions[0].data).toHaveLength(data.length)
  })
})

describe("decodeSerialized refuses a version 1 message", () => {
  const heap = (heapBytes: number) => refusalOf({ config: { heapBytes } })

  test("of more than 4096 bytes, signatures included", () => {
    const bytes = new Uint8Array(MAX_VERSION_ONE_BYTES + 1)
    bytes[0] = VERSION_ONE_BYTE

    const message = refusalOfBytes(bytes)

    expect(message).toContain("4097 bytes")
    expect(message).toContain("at most 4096")
  })

  test("with a configuration mask that sets a bit above 4", () => {
    expect(refusalOf({ mask: 0b100000 })).toContain("bit above bit 4")
    expect(refusalOf({ mask: 0xffff_ffff })).toContain("bit above bit 4")
  })

  test("with only one of the two priority fee bits", () => {
    expect(refusalOf({ mask: 0b01 })).toContain("only one of bits 0 and 1")
    expect(refusalOf({ mask: 0b10 })).toContain("only one of bits 0 and 1")
  })

  test("with a heap size that is not a multiple of 1024", () => {
    expect(heap(32_768 + 512)).toContain("heap size of 33280 bytes")
  })

  test("with a heap size below 32768", () => {
    expect(heap(16_384)).toContain("heap size of 16384 bytes")
  })

  test("with a heap size above 262144", () => {
    expect(heap(262_144 + 1024)).toContain("heap size of 263168 bytes")
  })

  test("that asks for 13 signatures", () => {
    const message = refusalOf({
      header: { requiredSignatures: 13, readonlySigned: 0, readonlyUnsigned: 1 },
      staticKeys: keys(14),
      instructions: [],
    })

    expect(message).toContain("13 signatures")
    expect(message).toContain("the most is 12")
  })

  test("that lists 65 addresses", () => {
    const message = refusalOf({ staticKeys: keys(65), instructions: [] })

    expect(message).toContain("65 addresses")
    expect(message).toContain("the most is 64")
  })

  test("that holds 65 instructions", () => {
    const instructions = Array.from({ length: 65 }, () => PARTS.instructions[1])

    const message = refusalOf({ instructions })

    expect(message).toContain("65 instructions")
    expect(message).toContain("the most is 64")
  })

  test("whose header does not fit its addresses", () => {
    const bad = (requiredSignatures: number, readonlySigned: number, readonlyUnsigned: number) =>
      refusalOf({ header: { requiredSignatures, readonlySigned, readonlyUnsigned } })

    expect(bad(0, 0, 0)).toContain("header")
    expect(bad(1, 1, 0)).toContain("header")
    expect(bad(1, 0, 3)).toContain("header")
    expect(bad(2, 0, 2)).toContain("header")
  })

  test("that lists an address twice", () => {
    expect(refusalOf({ staticKeys: [PAYER, PAYER, SOLANA_PROGRAMS.systemProgram] })).toContain(`${PAYER} twice`)
  })

  test("with an instruction whose program is not one of its addresses", () => {
    expect(refusalOf({ instructions: [{ programIndex: 3, accountIndexes: [0], data: new Uint8Array() }] })).toContain(
      "Instruction 0",
    )
  })

  test("with an instruction whose account is not one of its addresses", () => {
    const instructions = [PARTS.instructions[1], { programIndex: 2, accountIndexes: [0, 3], data: new Uint8Array() }]

    expect(refusalOf({ instructions })).toContain("Instruction 1")
  })

  describe("that ends early", () => {
    const config = { unitLimit: 200_000 }
    const bytes = versionOneBytes({ ...PARTS, config })
    const addressesEnd = ADDRESSES_AT + SOLANA_ADDRESS_BYTES * PARTS.staticKeys.length
    const configEnd = addressesEnd + 4
    const headersEnd = configEnd + 4 * PARTS.instructions.length

    test("inside the header", () => {
      expect(refusalOfBytes(bytes.subarray(0, 3))).toContain("ends before")
    })

    test("inside the addresses", () => {
      expect(refusalOfBytes(bytes.subarray(0, addressesEnd - 10))).toContain("ends before")
    })

    test("inside the configuration values", () => {
      expect(refusalOfBytes(bytes.subarray(0, configEnd - 2))).toContain("ends before")
    })

    test("inside the instruction headers", () => {
      expect(refusalOfBytes(bytes.subarray(0, headersEnd - 3))).toContain("ends before")
    })

    test("inside a payload", () => {
      expect(refusalOfBytes(bytes.subarray(0, bytes.length - 1))).toContain("ends before")
    })
  })

  test("with a stray byte after the last payload", () => {
    const message = refusalOfBytes(Uint8Array.of(...versionOneBytes(PARTS), 0))

    expect(message).toContain("1 bytes after its last instruction")
    expect(message).toContain("1 signatures would take 64")
  })

  test("with 64 bytes after a message that asks for two signatures", () => {
    const parts: VersionOneParts = {
      ...PARTS,
      header: { requiredSignatures: 2, readonlySigned: 0, readonlyUnsigned: 1 },
      signatures: [signatureOf(1)],
    }

    const message = refusalOf(parts)

    expect(message).toContain("64 bytes after its last instruction")
    expect(message).toContain("2 signatures would take 128")
  })

  test("that starts with a version other than 0, legacy or 1 by naming that version", () => {
    const bytes = versionOneBytes(PARTS)
    bytes[0] = 0x82

    expect(refusalOfBytes(bytes)).toContain("version 2")
  })
})
