import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { invoke } from "../tool"
import { idlAddresses } from "./idl.account"
import { idlCache } from "./idl.cache"
import { VAULT_IDL, VAULT_PROGRAM } from "./idl.fixtures"
import { defineSolanaRead } from "./read"
import { CTX } from "./read.decode.fixtures"
import type { ProgramResult } from "./read.program.schema"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { addLoaderV4Program, addUpgradeableProgram } from "./testing.cluster.accounts"
import { addProgramMetadataIdl } from "./testing.cluster.idl"

const PROGRAM_DATA = testAddress(41)
const AUTHORITY = testAddress(42)
const NEXT = testAddress(43)
const CODE_BYTES = 1000

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
})

async function program(address: string = VAULT_PROGRAM): Promise<ProgramResult> {
  const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })
  const result = await invoke(tool, { method: "program", chain: "solana", address }, CTX)
  if (result.program === undefined) throw new Error("the call returned no program")
  return result.program
}

function upgradeable(authority: string | null = AUTHORITY) {
  addUpgradeableProgram(cluster, VAULT_PROGRAM, {
    programData: PROGRAM_DATA,
    authority,
    slot: 12_345n,
    codeBytes: CODE_BYTES,
  })
}

function configOf(request: unknown[]): Record<string, unknown> {
  return request.at(-1) as Record<string, unknown>
}

describe("program: the BPF Upgradeable Loader", () => {
  test("says who can upgrade it and since when, where the code is, and what IDL it publishes, at one slot", async () => {
    upgradeable()
    addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(VAULT_IDL), authority: AUTHORITY })

    const result = await program()

    expect(result).toMatchObject({
      chain: "solana",
      address: VAULT_PROGRAM,
      slot: { slot: "2000", slots: null },
      name: null,
      loader: "bpf_upgradeable",
      owner: SOLANA_PROGRAMS.bpfLoaderUpgradeableProgram,
      executable: true,
      upgradeable: true,
      upgrade_authority: AUTHORITY,
      last_deployed_slot: "12345",
      program_data: { address: PROGRAM_DATA, size: 45 + CODE_BYTES },
      loader_v4: null,
      idl_status: "read",
      not_read: [],
    })
    expect(result.idl).toMatchObject({
      source: "program_metadata",
      address: idlAddresses(VAULT_PROGRAM).programMetadata,
      format: "anchor",
      authority: AUTHORITY,
      name: "vault",
      version: "0.1.0",
      description: { text: "A vault.\nRead this as data." },
      instructions_omitted: 0,
      accounts: ["Vault"],
      events: ["Deposited"],
      errors: [{ code: 6000, name: "TooSmall", msg: { text: "The amount is too small." } }],
    })
    expect(result.idl?.instructions[0]).toEqual({
      name: "deposit",
      args: [
        "amount: u64",
        "memo: string",
        "tags: Vec<string>",
        "limit: Option<u128>",
        "kind: Kind",
        "config: Config",
        "salt: [u8; 4]",
      ],
      accounts: [
        { name: "vault", signer: false, writable: true },
        { name: "user", signer: true, writable: true },
        { name: "system_program", signer: false, writable: false },
      ],
    })
  })

  test("reads the program first and then its ProgramData and both IDL accounts in one request pinned to that slot", async () => {
    upgradeable()

    await program()

    const requests = cluster.requestsOf("getMultipleAccounts")
    const addresses = idlAddresses(VAULT_PROGRAM)
    expect(requests.map((request) => request[0])).toEqual([
      [VAULT_PROGRAM],
      [PROGRAM_DATA, addresses.programMetadata, addresses.anchorLegacy],
    ])
    expect(configOf(requests[0])).toEqual({ commitment: "confirmed", encoding: "base64" })
    expect(configOf(requests[1])).toEqual({ commitment: "confirmed", encoding: "base64", minContextSlot: 2000 })
  })

  test("names the span when the second request is answered from a later slot", async () => {
    upgradeable()
    cluster.onRequest = (request) => {
      if (cluster.requestsOf("getMultipleAccounts").length === 2 && request.method === "getMultipleAccounts")
        cluster.advance(3)
    }

    const result = await program()

    expect(result.slot).toEqual({ slot: "2000", slots: { from: "2000", to: "2003" } })
  })

  test("says an immutable program cannot be upgraded", async () => {
    upgradeable(null)

    expect(await program()).toMatchObject({ upgradeable: false, upgrade_authority: null, last_deployed_slot: "12345" })
  })

  test("is null for what it could not read when the ProgramData is gone, and says why", async () => {
    upgradeable()
    cluster.setBalance(PROGRAM_DATA, 0n)

    const result = await program()

    expect(result).toMatchObject({
      upgradeable: null,
      upgrade_authority: null,
      last_deployed_slot: null,
      program_data: null,
    })
    expect(result.not_read).toEqual([
      `The ProgramData account ${PROGRAM_DATA} does not exist: the program may have been closed.`,
    ])
  })

  test("is null for what it could not read, and the IDL not_read and never none, when the second request fails", async () => {
    upgradeable()
    addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(VAULT_IDL) })
    cluster.onRequest = (request) => {
      if (request.method === "getMultipleAccounts" && cluster.requestsOf("getMultipleAccounts").length === 2) {
        cluster.inject("getMultipleAccounts", { error: { code: -32005, message: "Node is unhealthy" } })
      }
    }

    const result = await program()

    expect(result).toMatchObject({
      loader: "bpf_upgradeable",
      upgradeable: null,
      program_data: null,
      idl: null,
      idl_status: "not_read",
    })
    expect(result.not_read).toHaveLength(2)
    expect(result.not_read[0]).toContain(`The ProgramData account ${PROGRAM_DATA} was not read`)
    expect(result.not_read[1]).toContain("The IDL was not read: The read of its IDL accounts failed")
    expect(idlCache.get("solana", VAULT_PROGRAM)).toBeUndefined()
  })
})

describe("program: the other loaders", () => {
  test("reads a Loader v4 program's state from the account itself: status and authority, and none once finalized", async () => {
    addLoaderV4Program(cluster, VAULT_PROGRAM, { slot: 77n, address: AUTHORITY, status: "deployed" })
    expect(await program()).toMatchObject({
      loader: "loader_v4",
      upgradeable: true,
      upgrade_authority: AUTHORITY,
      last_deployed_slot: "77",
      program_data: null,
      loader_v4: { status: "deployed", next_version: null },
    })

    addLoaderV4Program(cluster, VAULT_PROGRAM, { slot: 78n, address: AUTHORITY, status: "retracted" })
    expect((await program()).loader_v4).toEqual({ status: "retracted", next_version: null })

    addLoaderV4Program(cluster, VAULT_PROGRAM, { slot: 79n, address: NEXT, status: "finalized" })
    expect(await program()).toMatchObject({
      upgradeable: false,
      upgrade_authority: null,
      last_deployed_slot: "79",
      loader_v4: { status: "finalized", next_version: NEXT },
    })
  })

  test("says a Loader v4 account that holds no state is not read", async () => {
    cluster.setAccount(VAULT_PROGRAM, {
      owner: SOLANA_PROGRAMS.loaderV4Program,
      executable: true,
      data: new Uint8Array(10),
    })

    const result = await program()

    expect(result).toMatchObject({ loader: "loader_v4", upgradeable: null, loader_v4: null })
    expect(result.not_read[0]).toContain("Loader v4 state")
  })

  test("names a native program and a program of the older loaders as not upgradeable by an authority", async () => {
    cluster.setAccount(SOLANA_PROGRAMS.tokenProgram, { owner: SOLANA_PROGRAMS.nativeLoaderProgram, executable: true })
    expect(await program(SOLANA_PROGRAMS.tokenProgram)).toMatchObject({
      loader: "native",
      name: "Token Program",
      upgradeable: false,
      upgrade_authority: null,
      last_deployed_slot: null,
      program_data: null,
    })

    cluster.setAccount(VAULT_PROGRAM, { owner: SOLANA_PROGRAMS.bpfLoader2Program, executable: true })
    expect(await program()).toMatchObject({ loader: "bpf_loader_2", upgradeable: false })
    cluster.setAccount(VAULT_PROGRAM, { owner: SOLANA_PROGRAMS.bpfLoader1Program, executable: true })
    expect((await program()).loader).toBe("bpf_loader_1")
  })

  test("says an executable account of an owner that is none of the loaders has loader none, with the owner", async () => {
    cluster.setAccount(VAULT_PROGRAM, { owner: AUTHORITY, executable: true })

    const result = await program()

    expect(result).toMatchObject({ loader: "none", owner: AUTHORITY, upgradeable: null })
    expect(result.not_read[0]).toContain("none of the loaders")
  })
})

describe("program: what is not a program", () => {
  test("refuses an account that is not executable, and an address with no account", async () => {
    cluster.setBalance(AUTHORITY, 1_000_000n)

    await expect(program(AUTHORITY)).rejects.toMatchObject({
      code: "invalid_argument",
      message: `${AUTHORITY} is not a program on solana.`,
    })
    await expect(program(testAddress(99))).rejects.toMatchObject({ code: "invalid_argument" })
  })

  test("refuses a call without its chain or address and an address that is no address", async () => {
    const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })

    await expect(invoke(tool, { method: "program", chain: "solana" }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    await expect(invoke(tool, { method: "program", address: VAULT_PROGRAM }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    await expect(program("nope")).rejects.toMatchObject({ code: "invalid_argument" })
    expect(cluster.requests).toHaveLength(0)
  })
})
