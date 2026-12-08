import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { invoke } from "../tool"
import { borsh, writeBorsh as w } from "./idl.borsh.fixtures"
import { idlCache } from "./idl.cache"
import { setComputeUnitLimit } from "./instructions"
import { defineSolanaRead } from "./read"
import { asBase58, asBase64, CTX, decode } from "./read.decode.fixtures"
import { testAddress, TRANSFER_VECTOR } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"

const PAYER = testAddress(1)
const MEMO = SOLANA_PROGRAMS.memoProgram

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
})

describe("decode of one instruction", () => {
  test("decodes data given as base58 for a known program, naming the accounts the caller lists", async () => {
    const data = borsh(w.u8(12), w.u64(2_500_000n), w.u8(6))

    const result = await decode(cluster, {
      data: asBase58(data),
      program: SOLANA_PROGRAMS.tokenProgram,
      accounts: [testAddress(5), testAddress(6), testAddress(7), PAYER],
    })

    expect(result).toMatchObject({
      kind: "instruction",
      slot: null,
      version: null,
      signed: false,
      signatures: [],
      fee_payer: null,
      signers: [],
      recent_blockhash: null,
      lookups: { tables: [], resolved: 0, unresolved: 0 },
    })
    expect(result.instructions[0]).toMatchObject({ name: "TransferChecked", args: { amount: "2500000", decimals: 6 } })
    expect(
      result.instructions[0].accounts.map(({ address, role, signer, writable }) => [address, role, signer, writable]),
    ).toEqual([
      [testAddress(5), "source", null, null],
      [testAddress(6), "mint", null, null],
      [testAddress(7), "destination", null, null],
      [PAYER, "authority", null, null],
    ])
  })

  test("takes 0x hex and empty data", async () => {
    const hex = await decode(cluster, { data: "0x020000003100000000000000", program: SOLANA_PROGRAMS.systemProgram })
    expect(hex.instructions[0]).toMatchObject({ name: "Transfer", args: { lamports: "49" } })

    const empty = await decode(cluster, { data: "0x", program: SOLANA_PROGRAMS.associatedTokenProgram })
    expect(empty.instructions[0].name).toBe("Create")
  })

  test("decodes a memo, and reads the compute budget out of a single instruction", async () => {
    const text = await decode(cluster, { data: asBase58(new TextEncoder().encode("note")), program: MEMO })
    expect(text.memos).toEqual([{ text: "note" }])

    const limit = await decode(cluster, {
      data: asBase58(setComputeUnitLimit(5).data),
      program: SOLANA_PROGRAMS.computeBudgetProgram,
    })
    expect(limit.compute_budget).toEqual({
      unit_limit: 5,
      unit_price_micro_lamports: null,
      priority_fee_lamports: null,
      heap_bytes: null,
      loaded_accounts_data_bytes: null,
    })
  })

  test("marks a memo that is not UTF-8 and one cut at 1024 bytes", async () => {
    const bad = await decode(cluster, { data: "0xfffe", program: MEMO })
    expect(bad.memos).toEqual([{ text: "0xfffe", invalid_utf8: true }])
    const long = await decode(cluster, { data: asBase58(new TextEncoder().encode("a".repeat(1100))), program: MEMO })
    expect(long.memos[0]).toMatchObject({ truncated_from: 1100 })
  })
})

describe("what decode refuses", () => {
  function refusal(args: Record<string, unknown>, method = "decode") {
    const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })
    return invoke(tool, { method, ...args }, CTX).then(
      () => "no refusal",
      (error: Error & { code: string }) => `${error.code}: ${error.message}`,
    )
  }

  test("takes no field of another method, and needs the cluster", async () => {
    expect(await refusal({ chain: "solana", transaction: "x", signature: "y" })).toBe(
      'invalid_argument: Method "decode" takes no `signature`.',
    )
    expect(await refusal({ chain: "solana", transaction: "x", address: "y" })).toBe(
      'invalid_argument: Method "decode" takes no `address`.',
    )
    expect(await refusal({ transaction: TRANSFER_VECTOR.signedBase64 })).toBe(
      'invalid_argument: Method "decode" needs `chain`.',
    )
    expect(await refusal({ chain: "solana", address: PAYER }, "transaction")).toContain(
      'Method "transaction" takes no `address`',
    )
    expect(await refusal({ chain: "solana", data: "0x", program: PAYER }, "program")).toContain(
      'Method "program" takes no `data`',
    )
    expect(await refusal({ chain: "solana", transaction: "x" }, "chains")).toContain('Method "chains" takes no `chain`')
  })

  test("takes one of transaction and data, and program and accounts only with data", async () => {
    const message = TRANSFER_VECTOR.signedBase64
    expect(await refusal({ chain: "solana" })).toContain("needs one of `transaction` and `data`")
    expect(await refusal({ chain: "solana", transaction: message, data: "0x" })).toContain(
      "needs one of `transaction` and `data`",
    )
    expect(await refusal({ chain: "solana", transaction: message, program: PAYER })).toContain("only with `data`")
    expect(await refusal({ chain: "solana", transaction: message, accounts: [PAYER] })).toContain("only with `data`")
    expect(await refusal({ chain: "solana", data: "0x" })).toContain("needs `program` with `data`")
  })

  test("names what is wrong with input that is no transaction or no data, and makes no request for it", async () => {
    expect(await refusal({ chain: "solana", transaction: "" })).toContain("that is not empty")
    expect(await refusal({ chain: "solana", transaction: "hello!" })).toContain("base64 or base58")
    expect(await refusal({ chain: "solana", transaction: "A".repeat(5701) })).toContain(
      "at most 4096 bytes: it is not a transaction",
    )
    expect(await refusal({ chain: "solana", transaction: asBase64(new Uint8Array(1233)) })).toContain("1233 bytes")
    expect(await refusal({ chain: "solana", transaction: asBase64(Uint8Array.of(1, 2, 3, 4, 5)) })).toContain(
      "not a message (",
    )
    expect(await refusal({ chain: "solana", data: "0xabc", program: PAYER })).toContain("whole bytes of hex digits")
    expect(await refusal({ chain: "solana", data: "0OIl", program: PAYER })).toContain("base58 text")
    expect(await refusal({ chain: "solana", data: "0x", program: "nope" })).toContain(
      'The program "nope" is not a Solana address',
    )
    expect(await refusal({ chain: "solana", data: "0x", program: PAYER, accounts: [PAYER, "bad"] })).toContain(
      "accounts[1]",
    )
    expect(await refusal({ chain: "solana", data: `0x${"00".repeat(1233)}`, program: PAYER })).toContain(
      "at most 1232 bytes",
    )
    expect(cluster.requests).toHaveLength(0)
  })
})
