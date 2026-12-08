import { beforeEach, describe, expect, test } from "bun:test"
import { base58, base64 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { invoke } from "../tool"
import { encodeBase58, patternBytes } from "./base58.fixtures"
import { idlCache } from "./idl.cache"
import { SIGNATURE_BYTES } from "./message"
import { hashOf, signatureOf, versionOneBytes } from "./message.decode.fixtures"
import { MAX_VERSION_ONE_BYTES, VERSION_ONE_BYTE } from "./message.decode.v1"
import { LANDED_VERSION_ONE } from "./message.decode.v1.fixtures"
import { defineSolanaRead } from "./read"
import { asBase58, asBase64, CTX, decode } from "./read.decode.fixtures"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"

const PAYER = testAddress(1)
const IGNORED_INSTRUCTIONS =
  "A version 1 message takes its compute budget from its own configuration: its Compute Budget instructions are ignored."

/** The bytes of instruction data that put a version 1 transaction past what the shared base58 codec decodes. */
const LONG_DATA_BYTES = 3300

/** The transaction that landed with a priority fee, a unit limit and a data limit. */
const [LANDED] = LANDED_VERSION_ONE
const LANDED_BYTES = base64.decode(LANDED.base64)

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
})

describe("decode of a version 1 transaction", () => {
  test("reads one that landed on mainnet: version, signer, lookups, no signature bytes and the configured budget", async () => {
    const result = await decode(cluster, { transaction: asBase64(LANDED_BYTES) })

    const { accountKeys, recentBlockhash, instructions } = LANDED.message
    expect(result).toMatchObject({
      kind: "transaction",
      version: "1",
      signed: true,
      signatures: [{ signer: accountKeys[0], signed: true }],
      fee_payer: accountKeys[0],
      signers: [accountKeys[0]],
      recent_blockhash: recentBlockhash,
      lookups: { tables: [], resolved: 0, unresolved: 0 },
      instructions_omitted: 0,
    })
    expect(result.instructions).toHaveLength(instructions.length)
    expect(result.compute_budget).toEqual({
      unit_limit: 12_000,
      unit_price_micro_lamports: null,
      priority_fee_lamports: "2000",
      heap_bytes: null,
      loaded_accounts_data_bytes: 8_388_608,
    })
    const signature = LANDED_BYTES.subarray(LANDED_BYTES.length - SIGNATURE_BYTES)
    const text = JSON.stringify(result)
    expect(text).not.toContain(base58.encode(signature))
    expect(text).not.toContain(asBase64(signature))
  })

  test("reads the one of 1249 bytes with two signatures, as base64 and as base58", async () => {
    const landed = LANDED_VERSION_ONE.find(({ signatures }) => signatures === 2)
    if (landed === undefined) throw new Error("no fixture with two signatures")
    const bytes = base64.decode(landed.base64)
    expect(bytes.length).toBe(1249)

    const fromBase64 = await decode(cluster, { transaction: asBase64(bytes) })
    const fromBase58 = await decode(cluster, { transaction: asBase58(bytes) })

    expect(fromBase64).toMatchObject({
      version: "1",
      signed: true,
      signers: landed.message.accountKeys.slice(0, 2),
      fee_payer: landed.message.accountKeys[0],
    })
    expect(fromBase64.signatures).toEqual(
      landed.message.accountKeys.slice(0, 2).map((signer) => ({ signer, signed: true })),
    )
    expect(fromBase58).toEqual(fromBase64)
  })

  test("reads one of about 3500 bytes as base58, which the shared codec cannot, the same as base64", async () => {
    const bytes = versionOneBytes({
      header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
      staticKeys: [PAYER, testAddress(40)],
      recentBlockhash: hashOf(4),
      instructions: [{ programIndex: 1, accountIndexes: [0], data: patternBytes(LONG_DATA_BYTES) }],
      config: { unitLimit: 1_000_000 },
      signatures: [signatureOf(1)],
    })
    expect(bytes.length).toBeGreaterThan(3400)
    expect(bytes.length).toBeLessThan(3600)

    const fromBase58 = await decode(cluster, { transaction: encodeBase58(bytes) })
    const fromBase64 = await decode(cluster, { transaction: asBase64(bytes) })

    expect(fromBase58).toMatchObject({ version: "1", signed: true })
    expect(fromBase58.instructions[0]).toMatchObject({ data_bytes: LONG_DATA_BYTES })
    expect(fromBase58).toEqual(fromBase64)
  })

  test("keeps the budget of its configuration beside a Compute Budget instruction, which it decodes and notes as ignored", async () => {
    const bytes = versionOneBytes({
      header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
      staticKeys: [PAYER, SOLANA_PROGRAMS.computeBudgetProgram],
      recentBlockhash: hashOf(4),
      instructions: [{ programIndex: 1, accountIndexes: [], data: Uint8Array.of(2, 0xe0, 0x93, 0x04, 0) }],
      config: { priorityFee: 5n, unitLimit: 100_000 },
      signatures: [signatureOf(1)],
    })

    const result = await decode(cluster, { transaction: asBase64(bytes) })

    expect(result.version).toBe("1")
    expect(result.instructions[0]).toMatchObject({ name: "SetComputeUnitLimit", args: { units: 300_000 } })
    expect(result.compute_budget).toEqual({
      unit_limit: 100_000,
      unit_price_micro_lamports: null,
      priority_fee_lamports: "5",
      heap_bytes: null,
      loaded_accounts_data_bytes: null,
    })
    expect(result.not_read).toEqual([IGNORED_INSTRUCTIONS])
  })

  test("has no compute budget when its configuration sets nothing", async () => {
    const bytes = versionOneBytes({
      header: { requiredSignatures: 1, readonlySigned: 0, readonlyUnsigned: 1 },
      staticKeys: [PAYER, SOLANA_PROGRAMS.systemProgram],
      recentBlockhash: hashOf(4),
      instructions: [],
      signatures: [signatureOf(1)],
    })

    expect((await decode(cluster, { transaction: asBase64(bytes) })).compute_budget).toBeNull()
  })
})

describe("decode of a transaction that is too long", () => {
  function refusal(transaction: string): Promise<string> {
    const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })
    return invoke(tool, { method: "decode", chain: "solana", transaction }, CTX).then(
      () => "no refusal",
      (error: Error & { code: string }) => `${error.code}: ${error.message}`,
    )
  }

  test("still refuses a legacy transaction over 1232 bytes, naming the limit of a legacy or v0 one", async () => {
    const message = await refusal(asBase64(new Uint8Array(1233)))

    expect(message).toContain("invalid_argument")
    expect(message).toContain("1233 bytes")
    expect(message).toContain("a legacy or v0 transaction is at most 1232")
  })

  test("refuses a version 1 transaction over 4096 bytes", async () => {
    const bytes = new Uint8Array(MAX_VERSION_ONE_BYTES + 1)
    bytes[0] = VERSION_ONE_BYTE

    expect(await refusal(asBase64(bytes))).toContain("a version 1 transaction is at most 4096")
  })
})
