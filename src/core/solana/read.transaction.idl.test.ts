import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { idlAddresses } from "./idl.account"
import { idlCache } from "./idl.cache"
import { CLOSE_DISCRIMINATOR, VAULT_IDL, VAULT_PROGRAM } from "./idl.fixtures"
import { systemTransfer } from "./instructions"
import { instruction, landedTransaction, PAYER, signatureText, landedOf } from "./read.transaction.fixtures"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { addProgramMetadataIdl } from "./testing.cluster.idl"

const SYSTEM = SOLANA_PROGRAMS.systemProgram
const VAULT_ACCOUNT = testAddress(21)
const ROUTER = testAddress(60)
const CLOSE = Uint8Array.from(CLOSE_DISCRIMINATOR)
const TOO_SMALL = 6000
const TOO_SMALL_HEX = "0x1770"

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
})

function withIdl() {
  addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(VAULT_IDL), authority: PAYER })
}

/** A v0 transaction whose `close` of the vault program has the vault account and the System program loaded from a table, and one inner transfer. */
function v0Close(signature: string) {
  return landedTransaction({
    signature,
    version: "0",
    keys: [PAYER, VAULT_PROGRAM],
    readonlyUnsigned: 1,
    instructions: [instruction(1, [2, 0, 3], CLOSE)],
    meta: {
      loadedAddresses: { writable: [VAULT_ACCOUNT], readonly: [SYSTEM] },
      innerInstructions: [
        { index: 0, instructions: [instruction(3, [0, 2], systemTransfer(PAYER, VAULT_ACCOUNT, 5n).data)] },
      ],
    },
  })
}

describe("a v0 transaction with loaded addresses", () => {
  test("indexes the loaded accounts after its own, decodes with the IDL and nests the inner instructions", async () => {
    withIdl()
    const signature = signatureText(21)
    cluster.addTransaction(v0Close(signature))

    const transaction = await landedOf(cluster, signature)

    expect(transaction).toMatchObject({ version: "0", account_keys: 4, status: "confirmed" })
    expect(transaction.instructions).toEqual([
      {
        program: { address: VAULT_PROGRAM, name: "vault" },
        name: "close",
        args: {},
        accounts: [
          { address: VAULT_ACCOUNT, role: "vault", signer: false, writable: true },
          { address: PAYER, role: "authority.owner", signer: true, writable: true },
          { address: SYSTEM, role: "authority.recipient", signer: false, writable: false },
        ],
        source: "idl",
        idl: {
          source: "program_metadata",
          address: idlAddresses(VAULT_PROGRAM).programMetadata,
          format: "anchor",
          cached: false,
        },
        data_bytes: CLOSE.length,
        inner_instructions: [
          {
            program: { address: SYSTEM, name: "System Program" },
            name: "Transfer",
            args: { lamports: "5" },
            accounts: [
              { address: PAYER, role: "from", signer: true, writable: true },
              { address: VAULT_ACCOUNT, role: "to", signer: false, writable: true },
            ],
            source: "known",
            data_bytes: 12,
          },
        ],
        inner_instructions_omitted: 0,
      },
    ])
  })

  test("reads the IDLs in one request and says they are the current ones, not the transaction's", async () => {
    withIdl()
    const signature = signatureText(22)
    cluster.addTransaction(v0Close(signature))

    const { not_read } = await landedOf(cluster, signature)

    const { programMetadata, anchorLegacy } = idlAddresses(VAULT_PROGRAM)
    expect(cluster.requestsOf("getMultipleAccounts")).toHaveLength(1)
    expect(cluster.requestsOf("getMultipleAccounts")[0][0]).toEqual([programMetadata, anchorLegacy])
    expect(not_read).toEqual([
      expect.stringMatching(/read at the current slot \(2000\).*not as of the transaction's slot 1990/),
    ])
  })

  test("takes an IDL read in the last ten minutes from the cache and asks for none", async () => {
    withIdl()
    const first = signatureText(23)
    const second = signatureText(24)
    cluster.addTransaction(v0Close(first)).addTransaction(v0Close(second))

    await landedOf(cluster, first)
    const cached = await landedOf(cluster, second)

    expect(cluster.requestsOf("getMultipleAccounts")).toHaveLength(1)
    expect(cached.instructions?.[0]?.idl?.cached).toBe(true)
    expect(cached.not_read).toEqual([expect.stringContaining("cache")])
  })

  test("decodes by the data alone and reads no IDL when every program is a known one", async () => {
    const signature = signatureText(25)
    cluster.addTransaction(
      landedTransaction({
        signature,
        keys: [PAYER, SYSTEM],
        readonlyUnsigned: 1,
        instructions: [instruction(1, [0, 0], systemTransfer(PAYER, PAYER, 1n).data)],
      }),
    )

    await landedOf(cluster, signature)

    expect(cluster.requestsOf("getMultipleAccounts")).toEqual([])
  })

  test("leaves an instruction unknown and names the failed read when the IDL could not be read", async () => {
    const signature = signatureText(26)
    cluster.addTransaction(v0Close(signature))
    cluster.inject("getMultipleAccounts", { http: { status: 500, body: "down" } })

    const transaction = await landedOf(cluster, signature)

    expect(transaction.status).toBe("confirmed")
    expect(transaction.instructions?.[0]).toMatchObject({ source: "unknown", name: null })
    expect(transaction.not_read).toEqual([expect.stringContaining("its IDL was not read")])
  })

  test("looks up the IDLs of at most eight programs and says which were not looked up", async () => {
    const signature = signatureText(27)
    const programs = Array.from({ length: 9 }, (_, index) => testAddress(100 + index))
    cluster.addTransaction(
      landedTransaction({
        signature,
        keys: [PAYER, ...programs],
        readonlyUnsigned: 9,
        instructions: programs.map((_, index) => instruction(index + 1, [0], Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8))),
      }),
    )

    const { not_read } = await landedOf(cluster, signature)

    expect(cluster.requestsOf("getMultipleAccounts")[0][0]).toHaveLength(16)
    expect(not_read.filter((note) => note.includes("at most 8 programs"))).toHaveLength(1)
    expect(not_read.filter((note) => note.includes("has no IDL"))).toHaveLength(8)
  })
})

describe("the error of a failed transaction", () => {
  const failing = (signature: string, err: unknown, logs: string[] = [], program = VAULT_PROGRAM) =>
    landedTransaction({
      signature,
      keys: [PAYER, program],
      readonlyUnsigned: 1,
      instructions: [instruction(1, [0], CLOSE)],
      meta: { err, logMessages: logs },
    })

  test("names a custom error from the IDL of the program that raised it", async () => {
    withIdl()
    const signature = signatureText(31)
    cluster.addTransaction(
      failing(signature, { InstructionError: [0, { Custom: TOO_SMALL }] }, [
        `Program ${VAULT_PROGRAM} invoke [1]`,
        `Program ${VAULT_PROGRAM} failed: custom program error: ${TOO_SMALL_HEX}`,
      ]),
    )

    const transaction = await landedOf(cluster, signature)

    expect(transaction.status).toBe("failed")
    expect(transaction.error).toEqual({
      kind: "InstructionError",
      instruction_index: 0,
      instruction_error: "Custom",
      custom_code: TOO_SMALL,
      custom_error: { program: VAULT_PROGRAM, name: "TooSmall", message: "The amount is too small." },
      message: JSON.stringify({ InstructionError: [0, { Custom: TOO_SMALL }] }),
    })
  })

  test("names the error from the program the log says failed first, not the one that called it", async () => {
    withIdl()
    const signature = signatureText(32)
    cluster.addTransaction(
      failing(
        signature,
        { InstructionError: [0, { Custom: TOO_SMALL }] },
        [
          `Program ${ROUTER} invoke [1]`,
          `Program ${VAULT_PROGRAM} invoke [2]`,
          `Program ${VAULT_PROGRAM} failed: custom program error: ${TOO_SMALL_HEX}`,
          `Program ${ROUTER} failed: custom program error: ${TOO_SMALL_HEX}`,
        ],
        ROUTER,
      ),
    )

    const { error, not_read } = await landedOf(cluster, signature)

    expect(error?.custom_error).toEqual({
      program: VAULT_PROGRAM,
      name: "TooSmall",
      message: "The amount is too small.",
    })
    expect(cluster.requestsOf("getMultipleAccounts")[0][0]).toEqual([
      idlAddresses(VAULT_PROGRAM).programMetadata,
      idlAddresses(VAULT_PROGRAM).anchorLegacy,
      idlAddresses(ROUTER).programMetadata,
      idlAddresses(ROUTER).anchorLegacy,
    ])
    expect(not_read).toContainEqual(expect.stringContaining(`Program ${ROUTER} is not one the package decodes`))
  })

  test("leaves a code the IDL does not list unnamed and says why", async () => {
    withIdl()
    const signature = signatureText(33)
    cluster.addTransaction(failing(signature, { InstructionError: [0, { Custom: 7000 }] }))

    const { error, not_read } = await landedOf(cluster, signature)

    expect(error).toMatchObject({ custom_code: 7000, custom_error: null })
    expect(not_read).toContainEqual(expect.stringContaining("The custom error 7000 of program"))
    expect(not_read).toContainEqual(expect.stringContaining("lists no error with that code"))
  })

  test("leaves a code unnamed when the program publishes no IDL, and when the IDL could not be read", async () => {
    const signature = signatureText(34)
    cluster.addTransaction(failing(signature, { InstructionError: [0, { Custom: TOO_SMALL }] }))

    const none = await landedOf(cluster, signature)
    expect(none.error?.custom_error).toBeNull()
    expect(none.not_read).toContainEqual(expect.stringContaining("publishes no IDL"))

    idlCache.clear()
    cluster.inject("getMultipleAccounts", { http: { status: 500, body: "down" } })
    const unread = await landedOf(cluster, signature)
    expect(unread.not_read).toContainEqual(expect.stringContaining("its IDL was not read"))
  })

  test("shows an error that is not an instruction's by its name", async () => {
    const signature = signatureText(35)
    cluster.addTransaction(failing(signature, { InsufficientFundsForRent: { account_index: 1 } }))

    const { error } = await landedOf(cluster, signature)

    expect(error).toEqual({
      kind: "InsufficientFundsForRent",
      instruction_index: null,
      instruction_error: null,
      custom_code: null,
      custom_error: null,
      message: JSON.stringify({ InsufficientFundsForRent: { account_index: 1 } }),
    })
  })

  test("shows an instruction error that has no code by its name", async () => {
    const signature = signatureText(36)
    cluster.addTransaction(failing(signature, { InstructionError: [0, "InvalidAccountData"] }))

    const { error } = await landedOf(cluster, signature)

    expect(error).toMatchObject({ instruction_index: 0, instruction_error: "InvalidAccountData", custom_code: null })
  })
})
