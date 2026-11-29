import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { invoke } from "../tool"
import { associatedTokenAddress } from "./address"
import { defineSolanaRead } from "./read"
import { addressOf, AUTHORITY, MINT, OTHER, PROGRAM, VOTER, WALLET } from "./read.address.fixtures"
import { CTX } from "./read.decode.fixtures"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { addUpgradeableProgram } from "./testing.cluster.accounts"
import { addProgramMetadataIdl } from "./testing.cluster.idl"

const SYSTEM = SOLANA_PROGRAMS.systemProgram
const SOL = 1_000_000_000n
/** The rent-exempt minimum of an account with no data in the fake: 128 bytes at 5080 lamports. */
const EMPTY_RENT = "0.00065024 SOL"

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
})

const address = (of: string) => addressOf(cluster, of)

describe("address: what an address is", () => {
  test("a funded wallet: owned by the System program, no data, a key that can sign, rent exempt", async () => {
    cluster.setBalance(WALLET, 2n * SOL)

    expect(await address(WALLET)).toEqual({
      chain: "solana",
      address: WALLET,
      slot: { slot: "2000", slots: null },
      exists: true,
      kind: "wallet",
      note: null,
      on_curve: true,
      balance: "2 SOL",
      owner: { address: SYSTEM, name: "System Program" },
      executable: false,
      space: 0,
      rent_exempt: true,
      rent_minimum: EMPTY_RENT,
      facts: null,
      not_read: [expect.stringContaining("reports no slot")],
    })
  })

  test("an address with no account is none, with no balance, and no rent is read", async () => {
    const result = await address(WALLET)

    expect(result).toMatchObject({
      exists: false,
      kind: "none",
      balance: "0 SOL",
      owner: null,
      executable: false,
      space: null,
      rent_exempt: null,
      rent_minimum: null,
      facts: null,
      not_read: [],
    })
    expect(result.note).toContain("never funded or closed")
    expect(cluster.requestsOf("getMinimumBalanceForRentExemption")).toEqual([])
  })

  test("a program derived address is off the curve, and a key is on it", async () => {
    const pda = associatedTokenAddress(WALLET, MINT, SOLANA_PROGRAMS.tokenProgram)
    cluster.setBalance(pda, 1n)
    cluster.setBalance(WALLET, 1n)

    expect((await address(pda)).on_curve).toBe(false)
    expect((await address(WALLET)).on_curve).toBe(true)
    expect((await address(testAddress(99))).on_curve).toBe(true)
  })

  test("an executable account is a program, owned by its loader", async () => {
    addUpgradeableProgram(cluster, PROGRAM, { programData: testAddress(9), authority: AUTHORITY, slot: 5n })

    expect(await address(PROGRAM)).toMatchObject({
      kind: "program",
      executable: true,
      owner: { address: SOLANA_PROGRAMS.bpfLoaderUpgradeableProgram, name: "BPF Upgradeable Loader" },
      facts: null,
    })
  })

  test("an account of another owner is data, and Program Metadata's own is program_metadata", async () => {
    cluster.setAccount(OTHER, { owner: PROGRAM, data: new Uint8Array(10) })
    const metadata = addProgramMetadataIdl(cluster, PROGRAM)

    expect(await address(OTHER)).toMatchObject({ kind: "data", space: 10, owner: { address: PROGRAM, name: null } })
    expect(await address(metadata)).toMatchObject({
      kind: "program_metadata",
      owner: { address: SOLANA_PROGRAMS.programMetadataProgram, name: "Program Metadata Program" },
    })
  })

  test("a vote account is vote", async () => {
    cluster.setAccount(VOTER, { owner: SOLANA_PROGRAMS.voteProgram, space: 3762 })

    expect(await address(VOTER)).toMatchObject({ kind: "vote", facts: null, not_read: [expect.any(String)] })
  })
})

describe("address: one slot and the rent", () => {
  test("reads the account with one getMultipleAccounts, as jsonParsed", async () => {
    cluster.setBalance(WALLET, SOL)

    const result = await address(WALLET)

    expect(result.slot).toEqual({ slot: "2000", slots: null })
    expect(cluster.requestsOf("getMultipleAccounts")).toEqual([
      [[WALLET], { commitment: "confirmed", encoding: "jsonParsed" }],
    ])
    expect(cluster.requestsOf("getAccountInfo")).toEqual([])
  })

  test("is not rent exempt when the balance is below the minimum for its space, which is the cluster's rate", async () => {
    cluster.setAccount(OTHER, { lamports: 1000n, space: 100 })
    cluster.lamportsPerByte = 6000n

    expect(await address(OTHER)).toMatchObject({
      rent_exempt: false,
      rent_minimum: "0.001368 SOL",
    })
    expect(cluster.requestsOf("getMinimumBalanceForRentExemption")).toEqual([[100, { commitment: "confirmed" }]])
  })

  test("is rent exempt at exactly the minimum", async () => {
    cluster.setAccount(OTHER, { lamports: cluster.rentFor(0) })

    expect(await address(OTHER)).toMatchObject({ rent_exempt: true, rent_minimum: EMPTY_RENT })
  })

  test("says the rent-exempt minimum has no slot of its own", async () => {
    cluster.setBalance(WALLET, SOL)

    const { not_read } = await address(WALLET)

    expect(not_read).toEqual([expect.stringMatching(/getMinimumBalanceForRentExemption, which reports no slot/)])
  })

  test("leaves the rent unknown, never false, when the minimum could not be read", async () => {
    cluster.setBalance(WALLET, 1n)
    cluster.inject("getMinimumBalanceForRentExemption", { http: { status: 500, body: "down" } })

    const result = await address(WALLET)

    expect(result).toMatchObject({ exists: true, rent_exempt: null, rent_minimum: null })
    expect(result.not_read).toEqual([expect.stringContaining("rent-exempt minimum was not read")])
  })

  test("a failed read of the account is upstream_error, not an account that is not there", async () => {
    cluster.inject("getMultipleAccounts", { http: { status: 500, body: "down" } })

    await expect(address(WALLET)).rejects.toMatchObject({ code: "upstream_error" })
  })
})

describe("the arguments of the address method", () => {
  test("an address that is not base58 of 32 bytes is invalid_argument, with no request", async () => {
    await expect(address("not an address")).rejects.toMatchObject({ code: "invalid_argument" })
    expect(cluster.requests).toHaveLength(0)
  })

  test("it needs a chain and an address, and takes no signature", async () => {
    const read = defineSolanaRead({ fetch: cluster.fetch, env: {} })
    await expect(invoke(read, { method: "address", chain: "solana" }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    await expect(invoke(read, { method: "address", address: WALLET }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    await expect(
      invoke(read, { method: "address", chain: "solana", address: WALLET, signature: "x" }, CTX),
    ).rejects.toMatchObject({ message: expect.stringContaining("takes no `signature`") })
  })
})
