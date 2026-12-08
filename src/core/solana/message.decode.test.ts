import { describe, expect, test } from "bun:test"
import { base64 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { isToolError } from "../errors"
import { compileLegacyMessage, MAX_TRANSACTION_BYTES } from "./message"
import { decodeMessage, decodeTransaction } from "./message.decode"
import { decodeSerialized } from "./message.decode.serialized"
import { hashOf, messageBytes, signatureOf, transactionBytes, type MessageParts } from "./message.decode.fixtures"
import { testAddress, TRANSFER_MESSAGE, TRANSFER_SIGNED_BYTES, TRANSFER_VECTOR } from "./testing"

const PAYER = testAddress(1)
const TABLE = testAddress(2)
const OTHER_TABLE = testAddress(3)

const V0_PARTS: MessageParts = {
  version: "0",
  header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
  staticKeys: [PAYER, SOLANA_PROGRAMS.systemProgram],
  recentBlockhash: hashOf(5),
  instructions: [
    { programIndex: 1, accountIndexes: [0, 2, 3], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) },
  ],
  lookups: [
    { table: TABLE, writableIndexes: [4], readonlyIndexes: [9, 10] },
    { table: OTHER_TABLE, writableIndexes: [], readonlyIndexes: [0] },
  ],
}

function refusal(work: () => unknown): string {
  try {
    work()
  } catch (error) {
    expect(isToolError(error) && error.code).toBe("invalid_argument")
    return (error as Error).message
  }
  throw new Error("the call did not refuse")
}

describe("decodeMessage", () => {
  test("reads a legacy message the encoder made: header, keys, blockhash and instructions by index", () => {
    const decoded = decodeMessage(compileLegacyMessage(TRANSFER_MESSAGE))

    expect(decoded).toEqual({
      version: "legacy",
      header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
      staticKeys: [TRANSFER_VECTOR.sender, TRANSFER_VECTOR.recipient, SOLANA_PROGRAMS.systemProgram],
      recentBlockhash: TRANSFER_VECTOR.blockhash,
      instructions: [
        { programIndex: 2, accountIndexes: [0, 1], data: Uint8Array.of(2, 0, 0, 0, 49, 0, 0, 0, 0, 0, 0, 0) },
      ],
      lookups: [],
      config: null,
    })
  })

  test("reads a v0 message with its address table lookups and their writable and read only indexes", () => {
    const decoded = decodeMessage(messageBytes(V0_PARTS))

    expect(decoded.version).toBe("0")
    expect(decoded.staticKeys).toEqual(V0_PARTS.staticKeys as string[])
    expect(decoded.lookups).toEqual(V0_PARTS.lookups as never)
    expect(decoded.instructions[0].accountIndexes).toEqual([0, 2, 3])
  })

  test("refuses a version other than legacy and 0", () => {
    const bytes = messageBytes(V0_PARTS)
    bytes[0] = 0x82
    expect(refusal(() => decodeMessage(bytes))).toContain("version 2")
  })

  test("refuses a message that ends early, one with bytes after its last field and a count that is not compact", () => {
    const bytes = messageBytes(V0_PARTS)
    expect(refusal(() => decodeMessage(bytes.subarray(0, 40)))).toContain("ends before")
    expect(refusal(() => decodeMessage(bytes.subarray(0, bytes.length - 3)))).toContain("compact-u16")
    expect(refusal(() => decodeMessage(Uint8Array.of(...bytes, 0)))).toContain("bytes after")
    expect(refusal(() => decodeMessage(Uint8Array.of(1, 0, 0, 0x80, 0)))).toContain("compact-u16")
  })

  test("refuses a header that does not fit its keys", () => {
    const bad = (header: MessageParts["header"]) => messageBytes({ ...V0_PARTS, header })
    expect(
      refusal(() => decodeMessage(bad({ requiredSignatures: 0, readonlySigned: 0, readonlyUnsigned: 0 }))),
    ).toContain("header")
    expect(
      refusal(() => decodeMessage(bad({ requiredSignatures: 3, readonlySigned: 0, readonlyUnsigned: 0 }))),
    ).toContain("header")
    expect(
      refusal(() => decodeMessage(bad({ requiredSignatures: 1, readonlySigned: 1, readonlyUnsigned: 0 }))),
    ).toContain("header")
    expect(
      refusal(() => decodeMessage(bad({ requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 2 }))),
    ).toContain("header")
  })

  test("refuses an instruction that names an account beyond the static keys and the loaded ones", () => {
    const parts: MessageParts = {
      ...V0_PARTS,
      instructions: [{ programIndex: 1, accountIndexes: [0, 6], data: new Uint8Array() }],
    }
    expect(refusal(() => decodeMessage(messageBytes(parts)))).toContain("Instruction 0")
    const program: MessageParts = {
      ...V0_PARTS,
      instructions: [{ programIndex: 6, accountIndexes: [], data: new Uint8Array() }],
    }
    expect(refusal(() => decodeMessage(messageBytes(program)))).toContain("Instruction 0")
  })

  test("refuses a program that is loaded through a lookup table, as the runtime does", () => {
    const parts: MessageParts = {
      ...V0_PARTS,
      instructions: [{ programIndex: 2, accountIndexes: [0], data: new Uint8Array() }],
    }
    expect(refusal(() => decodeMessage(messageBytes(parts)))).toContain("Instruction 0")
  })

  test("refuses a message that names more than 256 accounts", () => {
    const parts: MessageParts = {
      ...V0_PARTS,
      lookups: [
        { table: TABLE, writableIndexes: Array.from({ length: 255 }, (_, index) => index), readonlyIndexes: [1] },
      ],
      instructions: [],
    }
    expect(refusal(() => decodeMessage(messageBytes(parts)))).toContain("258 accounts")
  })
})

describe("decodeTransaction", () => {
  test("says a signed transaction is signed without returning the signature", () => {
    const decoded = decodeTransaction(TRANSFER_SIGNED_BYTES)

    expect(decoded.signed).toEqual([true])
    expect(JSON.stringify(decoded)).not.toContain(base64.encode(TRANSFER_SIGNED_BYTES.subarray(1, 65)))
    expect(decoded.message.staticKeys[0]).toBe(TRANSFER_VECTOR.sender)
  })

  test("says an all-zero signature is not signed", () => {
    expect(decodeTransaction(base64.decode(TRANSFER_VECTOR.unsignedBase64)).signed).toEqual([false])
  })

  test("reports each signature of a v0 transaction with several signers", () => {
    const parts: MessageParts = {
      ...V0_PARTS,
      header: { requiredSignatures: 2, readonlySigned: 0, readonlyUnsigned: 1 },
      staticKeys: [PAYER, testAddress(4), SOLANA_PROGRAMS.systemProgram],
    }
    const bytes = transactionBytes([signatureOf(0), signatureOf(7)], messageBytes(parts))

    expect(decodeTransaction(bytes).signed).toEqual([false, true])
  })

  test("refuses a count of signatures that the message does not ask for, and signatures cut short", () => {
    const message = messageBytes(V0_PARTS)
    expect(refusal(() => decodeTransaction(transactionBytes([signatureOf(1), signatureOf(1)], message)))).toContain(
      "carries 2 signatures",
    )
    expect(refusal(() => decodeTransaction(transactionBytes([signatureOf(1)], message).subarray(0, 40)))).toContain(
      "signatures",
    )
  })
})

describe("decodeSerialized", () => {
  test("takes a transaction as one", () => {
    expect(decodeSerialized(TRANSFER_SIGNED_BYTES).signed).toEqual([true])
  })

  test("takes a bare message as unsigned, with no signatures", () => {
    const decoded = decodeSerialized(messageBytes(V0_PARTS))

    expect(decoded.signed).toEqual([])
    expect(decoded.message.version).toBe("0")
  })

  test("refuses empty input and input over 1232 bytes as not a transaction", () => {
    expect(refusal(() => decodeSerialized(new Uint8Array()))).toContain("empty")
    expect(refusal(() => decodeSerialized(new Uint8Array(MAX_TRANSACTION_BYTES + 1)))).toContain("is not one")
    expect(refusal(() => decodeSerialized(new Uint8Array(MAX_TRANSACTION_BYTES + 1)))).toContain("1233 bytes")
    expect(refusal(() => decodeSerialized(new Uint8Array(MAX_TRANSACTION_BYTES + 1)))).toContain("legacy or v0")
  })

  test("names why neither a transaction nor a message fits", () => {
    const message = refusal(() => decodeSerialized(Uint8Array.of(1, 2, 3, 4, 5)))
    expect(message).toContain("not a transaction (")
    expect(message).toContain("not a message (")
  })

  test("takes input of exactly 1232 bytes to the decoder, which refuses it for its fields", () => {
    expect(refusal(() => decodeSerialized(new Uint8Array(MAX_TRANSACTION_BYTES)))).toContain("not a transaction (")
  })
})
