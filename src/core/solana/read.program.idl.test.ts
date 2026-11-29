import { beforeEach, describe, expect, test } from "bun:test"
import { deflateSync } from "node:zlib"
import { base64 } from "@scure/base"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { invoke } from "../tool"
import { idlAddresses } from "./idl.account"
import { idlCache } from "./idl.cache"
import { DRIFT_IDL_ACCOUNT_BASE64, DRIFT_PROGRAM } from "./idl.fixtures.mainnet"
import { CODAMA_IDL, LEGACY_IDL, VAULT_IDL, VAULT_PROGRAM } from "./idl.fixtures"
import { MAX_IDL_BYTES } from "./idl.inflate"
import { defineSolanaRead } from "./read"
import { CTX } from "./read.decode.fixtures"
import type { ProgramResult } from "./read.program.schema"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { addUpgradeableProgram } from "./testing.cluster.accounts"
import { addAnchorIdl, addProgramMetadataIdl, type ProgramMetadataInit } from "./testing.cluster.idl"

const AUTHORITY = testAddress(42)
const MANY = 100

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
  addUpgradeableProgram(cluster, VAULT_PROGRAM, { programData: testAddress(41), authority: AUTHORITY, slot: 1n })
})

async function program(address: string = VAULT_PROGRAM): Promise<ProgramResult> {
  const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })
  const result = await invoke(tool, { method: "program", chain: "solana", address }, CTX)
  if (result.program === undefined) throw new Error("the call returned no program")
  return result.program
}

function published(json: unknown, init: ProgramMetadataInit = {}) {
  addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(json), ...init })
}

describe("program: the IDL", () => {
  test("is none when both Program Metadata's idl account and the legacy Anchor account were read and neither exists", async () => {
    const result = await program()

    expect(result).toMatchObject({ idl: null, idl_status: "none", not_read: [] })
  })

  test("reads the legacy Anchor IDL account when Program Metadata holds none, with its authority", async () => {
    addAnchorIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(LEGACY_IDL), authority: AUTHORITY })

    const result = await program()

    expect(result.idl_status).toBe("read")
    expect(result.idl).toMatchObject({
      source: "anchor_legacy",
      address: idlAddresses(VAULT_PROGRAM).anchorLegacy,
      format: "anchor_pre_0_30",
      authority: AUTHORITY,
      name: "legacy_vault",
      version: "0.1.0",
      description: null,
      errors: [{ code: 6000, name: "Nope", msg: { text: "Nope." } }],
    })
    expect(result.idl?.instructions[0]).toEqual({
      name: "initializeUser",
      args: ["name: string", "owner: publicKey"],
      accounts: [
        { name: "user", signer: false, writable: true },
        { name: "authority", signer: true, writable: false },
      ],
    })
  })

  test("prefers Program Metadata over the legacy account", async () => {
    addAnchorIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(LEGACY_IDL), authority: AUTHORITY })
    published(VAULT_IDL)

    expect((await program()).idl?.source).toBe("program_metadata")
  })

  test("reads the IDL mainnet holds for Drift, which is stored with a zlib-compressed JSON body", async () => {
    cluster.setAccount(DRIFT_PROGRAM, { owner: SOLANA_PROGRAMS.bpfLoader2Program, executable: true })
    cluster.setAccount(idlAddresses(DRIFT_PROGRAM).programMetadata, {
      owner: SOLANA_PROGRAMS.programMetadataProgram,
      data: base64.decode(DRIFT_IDL_ACCOUNT_BASE64),
    })

    const result = await program(DRIFT_PROGRAM)

    expect(result.idl).toMatchObject({
      source: "program_metadata",
      format: "anchor",
      name: "drift",
      version: "0.1.2",
      authority: null,
    })
    expect(result.idl?.instructions.map(({ name }) => name)).toEqual([
      "withdraw_from_insurance_fund",
      expect.any(String),
      expect.any(String),
    ])
  })

  test("is not_read, with where and why, for an IDL at a URL and for one that is not JSON, never none", async () => {
    published(VAULT_IDL, { source: "url" })
    const url = await program()
    expect(url).toMatchObject({ idl: null, idl_status: "not_read" })
    expect(url.not_read[0]).toContain("The IDL was not read:")
    expect(url.not_read[0]).toContain("lives off-chain")

    published(VAULT_IDL, { format: "yaml" })
    const yaml = await program()
    expect(yaml.idl_status).toBe("not_read")
    expect(yaml.not_read[0]).toContain("stored as yaml")
  })

  test("is not_read when the IDL inflates past 2 MiB", async () => {
    published(VAULT_IDL, { stored: deflateSync(new Uint8Array(MAX_IDL_BYTES + 1)) })

    const result = await program()

    expect(result.idl_status).toBe("not_read")
    expect(result.not_read[0]).toContain("2 MiB")
  })

  test("lists a Codama IDL by its names only and says it is not used to decode", async () => {
    published(CODAMA_IDL, { format: "none" })

    const result = await program()

    expect(result.idl_status).toBe("read")
    expect(result.idl).toMatchObject({ format: "codama", name: "tinyProgram", version: "1.2.3", accounts: ["counter"] })
    expect(result.idl?.instructions).toEqual([
      { name: "increment", args: null, accounts: null },
      { name: "reset", args: null, accounts: null },
    ])
    expect(result.not_read).toEqual([
      "The IDL is a Codama one: only its names are listed, and nothing decodes with it.",
    ])
  })

  test("lists at most 80 instructions, accounts, events and errors and counts the rest", async () => {
    const named = (prefix: string) => Array.from({ length: MANY }, (_, index) => ({ name: `${prefix}${index}` }))
    published({
      instructions: named("ix").map((item) => ({ ...item, discriminator: [1], args: [], accounts: [] })),
      accounts: named("acc"),
      events: named("ev"),
      errors: named("err").map((item, index) => ({ ...item, code: index, msg: "m" })),
    })

    const { idl } = await program()

    expect(idl?.instructions).toHaveLength(80)
    expect(idl).toMatchObject({
      instructions_omitted: 20,
      accounts_omitted: 20,
      events_omitted: 20,
      errors_omitted: 20,
    })
    expect(idl?.accounts).toHaveLength(80)
    expect(idl?.errors).toHaveLength(80)
  })

  test("cuts a long description at 1024 bytes and says how long it was, and shows names as the IDL gives them", async () => {
    published({ ...VAULT_IDL, metadata: { name: "x".repeat(300), version: "1", description: "d".repeat(2000) } })

    const { idl } = await program()

    expect(idl?.description).toEqual({ text: "d".repeat(1024), truncated_from: 2000 })
    expect(idl?.name).toBe(`${"x".repeat(128)}…`)
  })

  test("keeps what it read for decode, to be served for ten minutes", async () => {
    published(VAULT_IDL)

    await program()

    expect(idlCache.get("solana", VAULT_PROGRAM)).toMatchObject({
      source: "program_metadata",
      idl: { format: "anchor" },
    })
  })
})
