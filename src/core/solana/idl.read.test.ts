import { describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { idlAddresses } from "./idl.account"
import { IDL_TTL_MS, IdlCache } from "./idl.cache"
import { CODAMA_IDL, LEGACY_IDL, VAULT_IDL, VAULT_PROGRAM } from "./idl.fixtures"
import { lookupIdl } from "./idl.read"
import type { IdlLookup, LoadedIdl } from "./idl.types"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { addAnchorIdl, addProgramMetadataIdl, type ProgramMetadataInit } from "./testing.cluster.idl"
import type { SolanaAccount } from "./reads"

const AUTHORITY = testAddress(80)
const addresses = idlAddresses(VAULT_PROGRAM)

/** What `readAccounts` would give for the two IDL addresses of the vault program, after the fake cluster holds them. */
async function lookup(setup: (cluster: FakeSolanaCluster) => void) {
  const cluster = new FakeSolanaCluster()
  setup(cluster)
  const read = async (address: string): Promise<SolanaAccount | null> => {
    const entry = cluster.entryAt(address)
    return entry?.kind === "plain"
      ? { lamports: entry.lamports, owner: entry.owner, executable: false, space: entry.space, data: entry.data }
      : null
  }
  return lookupIdl(VAULT_PROGRAM, addresses, [
    await read(addresses.programMetadata),
    await read(addresses.anchorLegacy),
  ])
}

/** The reason of a lookup that was not read; fails the test for any other. */
function reasonOf(result: IdlLookup): string {
  if (result.status !== "not_read") throw new Error(`the lookup was ${result.status}`)
  return result.reason
}

function pmp(cluster: FakeSolanaCluster, json: unknown, init: ProgramMetadataInit = {}) {
  addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(json), authority: AUTHORITY, ...init })
}

function legacy(cluster: FakeSolanaCluster, json: unknown) {
  addAnchorIdl(cluster, VAULT_PROGRAM, { content: JSON.stringify(json), authority: AUTHORITY })
}

describe("lookupIdl", () => {
  test("reads the Program Metadata IDL, with where it is and who may change it", async () => {
    const result = await lookup((cluster) => pmp(cluster, VAULT_IDL))

    expect(result).toMatchObject({
      status: "read",
      loaded: {
        source: "program_metadata",
        address: addresses.programMetadata,
        authority: AUTHORITY,
        idl: { format: "anchor" },
      },
    })
  })

  test("reads the legacy Anchor IDL when Program Metadata holds none", async () => {
    const result = await lookup((cluster) => legacy(cluster, LEGACY_IDL))

    expect(result).toMatchObject({
      status: "read",
      loaded: { source: "anchor_legacy", address: addresses.anchorLegacy, idl: { format: "anchor_pre_0_30" } },
    })
  })

  test("prefers Program Metadata when both exist", async () => {
    const result = await lookup((cluster) => {
      legacy(cluster, LEGACY_IDL)
      pmp(cluster, VAULT_IDL)
    })

    expect(result).toMatchObject({ status: "read", loaded: { source: "program_metadata" } })
  })

  test("is none only when neither account exists", async () => {
    expect(await lookup(() => {})).toEqual({ status: "none" })
  })

  test("is not_read, never the legacy IDL, when the Program Metadata account exists and cannot be read", async () => {
    const result = await lookup((cluster) => {
      pmp(cluster, VAULT_IDL, { source: "url" })
      legacy(cluster, LEGACY_IDL)
    })

    expect(reasonOf(result)).toContain("off-chain")
    expect(reasonOf(result)).toContain(addresses.programMetadata)
  })

  test("is not_read when the legacy account exists and cannot be read, and for text that is no IDL", async () => {
    const broken = await lookup((cluster) =>
      addAnchorIdl(cluster, VAULT_PROGRAM, { content: "x", authority: null, owner: testAddress(1) }),
    )
    expect(reasonOf(broken)).toContain("not owned")
    const notJson = await lookup((cluster) => addProgramMetadataIdl(cluster, VAULT_PROGRAM, { content: "<html>" }))
    expect(reasonOf(notJson)).toContain("does not parse as JSON")
  })

  test("reads a Codama IDL as a summary", async () => {
    const result = await lookup((cluster) => pmp(cluster, CODAMA_IDL, { format: "none" }))

    expect(result).toMatchObject({ status: "read", loaded: { idl: { format: "codama" } } })
  })

  test("names the Program Metadata program as the owner it requires", async () => {
    const result = await lookup((cluster) => pmp(cluster, VAULT_IDL, { owner: SOLANA_PROGRAMS.tokenProgram }))
    expect(reasonOf(result)).toContain("Program Metadata program")
  })
})

describe("IdlCache", () => {
  const loaded: LoadedIdl = {
    source: "program_metadata",
    address: addresses.programMetadata,
    authority: null,
    idl: {
      format: "codama",
      name: null,
      version: null,
      description: null,
      accounts: [],
      events: [],
      errors: [],
      instructionNames: [],
    },
  }

  test("keeps an IDL for ten minutes by cluster and program, then forgets it", () => {
    let now = 1_000
    const cache = new IdlCache(() => now)
    cache.set("solana", VAULT_PROGRAM, loaded)

    expect(cache.get("solana", VAULT_PROGRAM)).toBe(loaded)
    expect(cache.get("solana-devnet", VAULT_PROGRAM)).toBeUndefined()
    expect(cache.get("solana", testAddress(1))).toBeUndefined()
    now += IDL_TTL_MS - 1
    expect(cache.get("solana", VAULT_PROGRAM)).toBe(loaded)
    now += 1
    expect(cache.get("solana", VAULT_PROGRAM)).toBeUndefined()
  })

  test("keeps at most 32 IDLs, the oldest going first", () => {
    const cache = new IdlCache(() => 0)
    for (let index = 0; index < 33; index++) cache.set("solana", testAddress(index), loaded)

    expect(cache.get("solana", testAddress(0))).toBeUndefined()
    expect(cache.get("solana", testAddress(1))).toBe(loaded)
    expect(cache.get("solana", testAddress(32))).toBe(loaded)
  })

  test("forgets everything on clear", () => {
    const cache = new IdlCache()
    cache.set("solana", VAULT_PROGRAM, loaded)
    cache.clear()
    expect(cache.get("solana", VAULT_PROGRAM)).toBeUndefined()
  })
})
