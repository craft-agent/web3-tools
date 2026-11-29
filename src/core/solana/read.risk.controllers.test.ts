import { beforeEach, describe, expect, test } from "bun:test"
import { utf8ToBytes } from "@noble/hashes/utils.js"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { resetPriceCache } from "../prices/cache"
import { findProgramAddress } from "./address"
import {
  addToken2022,
  configOf,
  DERIVED,
  FREEZE_KEY,
  inArea,
  MINT,
  MINT_KEY,
  OTHER_KEY,
  OTHER_PROGRAM,
  setupRisk,
} from "./read.risk.fixtures"
import { testAddress } from "./testing"
import { addMultisig } from "./testing.cluster.accounts"

beforeEach(resetPriceCache)

const SIGNERS = [testAddress(90), testAddress(91), testAddress(92)]
const EMPTY_DERIVED = findProgramAddress([utf8ToBytes("empty")], OTHER_PROGRAM).address

const mintWith = (extension: string, state: Record<string, unknown>) => ({ extension, state })

describe("risk: who holds each power", () => {
  test("a key, a multisig, a derived address, a program and another program's account, each read at one slot", async () => {
    const { cluster, risk } = setupRisk()
    const multisig = testAddress(80)
    const program = testAddress(81)
    const account = testAddress(82)
    addMultisig(cluster, multisig, { signers: SIGNERS, required: 2 })
    cluster.setAccount(DERIVED, { owner: OTHER_PROGRAM, data: new Uint8Array(8) })
    cluster.setAccount(program, { executable: true, owner: SOLANA_PROGRAMS.bpfLoader2Program })
    cluster.setAccount(account, { owner: OTHER_PROGRAM })
    addToken2022(
      cluster,
      [
        mintWith("permanentDelegate", { delegate: DERIVED }),
        mintWith("pausableConfig", { authority: program, paused: false }),
        mintWith("mintCloseAuthority", { closeAuthority: account }),
        mintWith("interestBearingConfig", { rateAuthority: EMPTY_DERIVED, currentRate: 0 }),
      ],
      { mintAuthority: MINT_KEY, freezeAuthority: multisig },
    )

    const { controllers, controllers_omitted } = await risk()

    expect(controllers_omitted).toBe(0)
    expect(controllers).toEqual([
      { role: "mint_authority", address: MINT_KEY, kind: "key" },
      {
        role: "freeze_authority",
        address: multisig,
        kind: "multisig",
        threshold: 2,
        signers: SIGNERS,
        signers_omitted: 0,
      },
      {
        role: "permanent_delegate",
        address: DERIVED,
        kind: "pda",
        owner_program: { address: OTHER_PROGRAM, name: null },
      },
      {
        role: "pause_authority",
        address: program,
        kind: "program",
        owner_program: { address: SOLANA_PROGRAMS.bpfLoader2Program, name: "BPF Loader 2" },
      },
      {
        role: "close_authority",
        address: account,
        kind: "account",
        owner_program: { address: OTHER_PROGRAM, name: null },
      },
      { role: "rate_authority", address: EMPTY_DERIVED, kind: "pda" },
    ])
    const [mintRead, controllerRead] = cluster.requestsOf("getMultipleAccounts")
    expect(configOf(mintRead)).not.toHaveProperty("minContextSlot")
    expect(controllerRead?.[0]).toEqual([MINT_KEY, multisig, DERIVED, program, account, EMPTY_DERIVED])
    expect(configOf(controllerRead)).toMatchObject({ encoding: "jsonParsed", minContextSlot: 2000 })
  })

  test("a System-owned account is a key, and a multisig lists at most 11 signers and counts the rest", async () => {
    const { cluster, risk } = setupRisk()
    const multisig = testAddress(80)
    const signers = Array.from({ length: 15 }, (_, index) => testAddress(200 + index))
    cluster.setBalance(MINT_KEY, 1_000_000n)
    addMultisig(cluster, multisig, { signers, required: 3 })
    cluster.addMint(MINT, { mintAuthority: MINT_KEY, freezeAuthority: multisig })

    const { controllers } = await risk()

    expect(controllers[0]).toEqual({ role: "mint_authority", address: MINT_KEY, kind: "key" })
    expect(controllers[1]).toMatchObject({
      kind: "multisig",
      threshold: 3,
      signers: signers.slice(0, 11),
      signers_omitted: 4,
    })
  })

  test("at most 8 roles are looked at, those that someone holds first, and the rest are counted", async () => {
    const { cluster, risk } = setupRisk()
    const at = (index: number) => testAddress(300 + index)
    addToken2022(
      cluster,
      [
        mintWith("transferFeeConfig", {
          transferFeeConfigAuthority: at(1),
          withdrawWithheldAuthority: at(2),
          olderTransferFee: { epoch: 1, transferFeeBasisPoints: 0, maximumFee: 0 },
        }),
        mintWith("permanentDelegate", { delegate: at(3) }),
        mintWith("transferHook", { authority: at(4), programId: null }),
        mintWith("pausableConfig", { authority: at(5), paused: false }),
        mintWith("mintCloseAuthority", { closeAuthority: at(6) }),
        mintWith("interestBearingConfig", { rateAuthority: at(7), currentRate: 1 }),
        mintWith("metadataPointer", { authority: at(8), metadataAddress: null }),
      ],
      { mintAuthority: null, freezeAuthority: at(9) },
    )

    const result = await risk()

    expect(result.controllers).toHaveLength(8)
    expect(result.controllers.every(({ address }) => address !== null)).toBe(true)
    expect(result.controllers_omitted).toBe(2)
    expect(result.unknowns).toContainEqual("what the 2 role holders past the first 8 are")
  })

  test("accounts that cannot be read leave every holder unread and are an unknown, with the findings kept", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { mintAuthority: MINT_KEY, freezeAuthority: FREEZE_KEY })
    let reads = 0
    cluster.onRequest = (request) => {
      if (request.method === "getMultipleAccounts" && ++reads === 2) {
        cluster.inject("getMultipleAccounts", { error: { code: -32005, message: "Node is unhealthy" } })
      }
    }

    const result = await risk()

    expect(result.controllers).toEqual([
      { role: "mint_authority", address: MINT_KEY, kind: "unread" },
      { role: "freeze_authority", address: FREEZE_KEY, kind: "unread" },
    ])
    expect(result.unknowns).toContainEqual(expect.stringContaining("their accounts were not read"))
    expect(result.findings.map(({ area }) => area)).toEqual(["blocklist", "mint"])
  })
})

describe("risk: a single key holds powers", () => {
  test("a key that holds a high power is a medium finding with its roles and the areas, once per address", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { mintAuthority: MINT_KEY, freezeAuthority: MINT_KEY })

    const result = await risk()

    expect(inArea(result, "control")).toEqual([
      {
        severity: "medium",
        area: "control",
        finding: "a single key holds powers above",
        evidence: {
          address: MINT_KEY,
          kind: "key",
          roles: ["mint_authority", "freeze_authority"],
          areas: ["mint", "blocklist"],
        },
        confidence: "high",
      },
    ])
  })

  test("a multisig that needs one signature is a single key, and one that needs two is not", async () => {
    const { cluster, risk } = setupRisk()
    const multisig = testAddress(80)
    cluster.addMint(MINT, { mintAuthority: multisig })

    addMultisig(cluster, multisig, { signers: SIGNERS, required: 1 })
    expect(inArea(await risk(), "control")).toMatchObject([
      { evidence: { address: multisig, kind: "multisig", threshold: 1, roles: ["mint_authority"] } },
    ])

    addMultisig(cluster, multisig, { signers: SIGNERS, required: 2 })
    expect(inArea(await risk(), "control")).toEqual([])
  })

  test("a derived address, a power only a low finding rests on, and an unread holder are not a single key", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { mintAuthority: DERIVED })
    expect(inArea(await risk(), "control")).toEqual([])

    cluster.addMint(MINT)
    cluster.addMetadata({ mint: MINT, tokenStandard: 2, updateAuthority: OTHER_KEY })
    const lowOnly = await risk()
    expect(lowOnly.controllers).toContainEqual({ role: "metadata_update_authority", address: OTHER_KEY, kind: "key" })
    expect(inArea(lowOnly, "control")).toEqual([])
  })
})
