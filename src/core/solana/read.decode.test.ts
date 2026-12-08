import { beforeEach, describe, expect, test } from "bun:test"
import { base58 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { idlCache } from "./idl.cache"
import { borsh, writeBorsh as w } from "./idl.borsh.fixtures"
import {
  createIdempotentAta,
  setComputeUnitLimit,
  setComputeUnitPrice,
  systemTransfer,
  type SolanaInstruction,
} from "./instructions"
import { compileLegacyMessage, unsignedTransactionBase64 } from "./message"
import { hashOf, messageBytes } from "./message.decode.fixtures"
import { asBase58, asBase64, decode } from "./read.decode.fixtures"
import { testAddress, TRANSFER_MESSAGE, TRANSFER_SIGNED_BYTES, TRANSFER_VECTOR } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"

const PAYER = testAddress(1)
const BOB = testAddress(2)
const MEMO = SOLANA_PROGRAMS.memoProgram

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
})

/** The unsigned transaction of `instructions` paid by `PAYER`, as base64. */
function unsigned(instructions: SolanaInstruction[]): string {
  const message = compileLegacyMessage({ feePayer: PAYER, recentBlockhash: hashOf(3), instructions })
  return unsignedTransactionBase64(message)
}

function memo(text: string, signer = PAYER): SolanaInstruction {
  return {
    programId: MEMO,
    accounts: [{ address: signer, signer: true, writable: false }],
    data: new TextEncoder().encode(text),
  }
}

describe("decode of a legacy transaction", () => {
  test("decodes a signed transfer from its bytes alone: no request, and no signature in the result", async () => {
    const result = await decode(cluster, { transaction: TRANSFER_VECTOR.signedBase64 })

    expect(cluster.requests).toHaveLength(0)
    expect(result).toMatchObject({
      kind: "transaction",
      chain: "solana",
      slot: null,
      version: "legacy",
      signed: true,
      signatures: [{ signer: TRANSFER_VECTOR.sender, signed: true }],
      fee_payer: TRANSFER_VECTOR.sender,
      signers: [TRANSFER_VECTOR.sender],
      recent_blockhash: TRANSFER_VECTOR.blockhash,
      lookups: { tables: [], resolved: 0, unresolved: 0 },
      instructions_omitted: 0,
      compute_budget: null,
      memos: [],
      not_read: [],
    })
    expect(result.instructions).toEqual([
      {
        program: { address: SOLANA_PROGRAMS.systemProgram, name: "System Program" },
        name: "Transfer",
        args: { lamports: "49" },
        accounts: [
          { address: TRANSFER_VECTOR.sender, role: "from", signer: true, writable: true },
          { address: TRANSFER_VECTOR.recipient, role: "to", signer: false, writable: true },
        ],
        source: "known",
        data_bytes: 12,
      },
    ])
    const signature = TRANSFER_SIGNED_BYTES.subarray(1, 65)
    const text = JSON.stringify(result)
    expect(text).not.toContain(base58.encode(signature))
    expect(text).not.toContain(asBase64(signature))
  })

  test("reads the same transaction as base58, and an unsigned one as not signed", async () => {
    const result = await decode(cluster, { transaction: asBase58(TRANSFER_SIGNED_BYTES) })
    expect(result.signed).toBe(true)

    const open = await decode(cluster, { transaction: TRANSFER_VECTOR.unsignedBase64 })
    expect(open.signed).toBe(false)
    expect(open.signatures).toEqual([{ signer: TRANSFER_VECTOR.sender, signed: false }])
  })

  test("reads a bare message as unsigned and says so", async () => {
    const result = await decode(cluster, { transaction: asBase64(compileLegacyMessage(TRANSFER_MESSAGE)) })

    expect(result).toMatchObject({ kind: "transaction", signed: false, signatures: [] })
    expect(result.not_read[0]).toContain("bare message")
  })

  test("gives the compute budget and the memos, every instruction decoded and the accounts named by role", async () => {
    const result = await decode(cluster, {
      transaction: unsigned([
        setComputeUnitLimit(300_000),
        setComputeUnitPrice(2n ** 60n),
        createIdempotentAta(PAYER, testAddress(5), BOB, testAddress(6), SOLANA_PROGRAMS.tokenProgram),
        systemTransfer(PAYER, BOB, 5n),
        memo("hello"),
      ]),
    })

    expect(result.compute_budget).toEqual({
      unit_limit: 300_000,
      unit_price_micro_lamports: "1152921504606846976",
      priority_fee_lamports: null,
      heap_bytes: null,
      loaded_accounts_data_bytes: null,
    })
    expect(result.memos).toEqual([{ text: "hello" }])
    expect(result.instructions.map(({ name }) => name)).toEqual([
      "SetComputeUnitLimit",
      "SetComputeUnitPrice",
      "CreateIdempotent",
      "Transfer",
      "Memo",
    ])
    expect(result.instructions[2].accounts.map(({ role }) => role)).toEqual([
      "payer",
      "associated_token_account",
      "wallet",
      "mint",
      "system_program",
      "token_program",
    ])
    expect(result.instructions[4].accounts).toEqual([{ address: PAYER, role: "signer", signer: true, writable: true }])
    expect(result.instructions[0].program.name).toBe("Compute Budget Program")
  })

  test("reads the loaded accounts data size limit, and notes one set twice", async () => {
    const setLimit = (bytes: number): SolanaInstruction => ({
      programId: SOLANA_PROGRAMS.computeBudgetProgram,
      accounts: [],
      data: Uint8Array.of(4, ...w.u32(bytes)),
    })

    const once = await decode(cluster, { transaction: unsigned([setLimit(65_536)]) })
    expect(once.compute_budget).toEqual({
      unit_limit: null,
      unit_price_micro_lamports: null,
      priority_fee_lamports: null,
      heap_bytes: null,
      loaded_accounts_data_bytes: 65_536,
    })
    expect(once.not_read).toEqual([])

    const twice = await decode(cluster, { transaction: unsigned([setLimit(65_536), setLimit(1)]) })
    expect(twice.compute_budget?.loaded_accounts_data_bytes).toBe(65_536)
    expect(twice.not_read).toEqual([
      "The transaction sets the loaded accounts data size limit more than once; the cluster rejects that.",
    ])
  })

  test("carries a warning on an approval that hands a delegate the tokens", async () => {
    const approve: SolanaInstruction = {
      programId: SOLANA_PROGRAMS.tokenProgram,
      accounts: [
        { address: testAddress(5), signer: false, writable: true },
        { address: BOB, signer: false, writable: false },
        { address: PAYER, signer: true, writable: false },
      ],
      data: borsh(w.u8(4), w.u64(1_000n)),
    }

    const result = await decode(cluster, { transaction: unsigned([approve]) })

    expect(result.instructions[0]).toMatchObject({ name: "Approve", args: { amount: "1000" } })
    expect(result.instructions[0].warning).toContain("delegate move up to the amount")
    expect(result.instructions[0].accounts.map(({ role }) => role)).toEqual(["source", "delegate", "owner"])
  })

  test("says an instruction whose data does not decode is an error with the name and the data, not a failure", async () => {
    const broken: SolanaInstruction = {
      programId: SOLANA_PROGRAMS.systemProgram,
      accounts: [
        { address: PAYER, signer: true, writable: true },
        { address: BOB, signer: false, writable: true },
      ],
      data: Uint8Array.of(2, 0, 0, 0, 1, 2),
    }

    const [instruction] = (await decode(cluster, { transaction: unsigned([broken]) })).instructions

    expect(instruction).toMatchObject({ name: "Transfer", args: null, source: "known", data: "0x020000000102" })
    expect(instruction.error).toContain("lamports")
  })

  test("decodes the first 64 instructions and counts the rest, still reading the compute budget from all of them", async () => {
    const staticKeys = [PAYER, SOLANA_PROGRAMS.computeBudgetProgram]
    const instructions = Array.from({ length: 70 }, (_, index) => ({
      programIndex: 1,
      accountIndexes: [],
      data: Uint8Array.of(2, ...w.u32(index === 69 ? 777 : 1)),
    }))
    const bytes = messageBytes({
      header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
      staticKeys,
      recentBlockhash: hashOf(1),
      instructions,
    })

    const result = await decode(cluster, { transaction: asBase64(bytes) })

    expect(result.instructions).toHaveLength(64)
    expect(result.instructions_omitted).toBe(6)
    expect(result.compute_budget?.unit_limit).toBe(1)
    expect(result.not_read[0]).toBe(
      "The transaction sets the compute unit limit more than once; the cluster rejects that.",
    )
  })
})

describe("decode of an unknown program", () => {
  const UNKNOWN = testAddress(30)

  function call(): SolanaInstruction {
    return {
      programId: UNKNOWN,
      accounts: [
        { address: PAYER, signer: true, writable: true },
        { address: BOB, signer: false, writable: false },
      ],
      data: Uint8Array.of(9, 8, 7),
    }
  }

  test("gives the data and the accounts with no names, and names the program in not_read after looking for an IDL", async () => {
    const result = await decode(cluster, { transaction: unsigned([call()]) })

    expect(result.instructions[0]).toEqual({
      program: { address: UNKNOWN, name: null },
      name: null,
      args: null,
      accounts: [
        { address: PAYER, role: null, signer: true, writable: true },
        { address: BOB, role: null, signer: false, writable: false },
      ],
      source: "unknown",
      data_bytes: 3,
      data: "0x090807",
    })
    expect(result.not_read).toEqual([
      `Program ${UNKNOWN} is not one the package decodes and has no IDL on solana: its instructions are not decoded.`,
    ])
    expect(result.slot).toEqual({ slot: "2000", slots: null })
    expect(cluster.requestsOf("getMultipleAccounts")).toHaveLength(1)
  })

  test("cuts the data of a long instruction at 1024 bytes and says how long it was", async () => {
    const long = { ...call(), data: new Uint8Array(1100).fill(1) }
    const message = messageBytes({
      header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
      staticKeys: [PAYER, UNKNOWN],
      recentBlockhash: hashOf(1),
      instructions: [{ programIndex: 1, accountIndexes: [0], data: long.data }],
    })

    const [instruction] = (await decode(cluster, { transaction: asBase64(message) })).instructions

    expect(instruction.data).toHaveLength(2 + 2048)
    expect(instruction).toMatchObject({ data_bytes: 1100, data_truncated_from: 1100 })
  })
})
