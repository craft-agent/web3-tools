import { beforeEach, describe, expect, test } from "bun:test"
import { resetPriceCache } from "../prices/cache"
import {
  addToken2022,
  FREEZE_KEY,
  inArea,
  MINT,
  MINT_KEY,
  OTHER_KEY,
  OTHER_PROGRAM,
  setupRisk,
} from "./read.risk.fixtures"
import { testAddress } from "./testing"
import { addUpgradeableProgram } from "./testing.cluster.accounts"

beforeEach(resetPriceCache)

const HOOK_PROGRAM = testAddress(70)
const PROGRAM_DATA = testAddress(71)

describe("risk: powers over holders' tokens", () => {
  test("a permanent delegate is high, and nobody is when it is null", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [{ extension: "permanentDelegate", state: { delegate: OTHER_KEY } }])
    expect(inArea(await risk(), "funds")).toEqual([
      {
        severity: "high",
        area: "funds",
        finding: "one address can move or burn any holder's tokens",
        evidence: { permanent_delegate: OTHER_KEY },
        confidence: "high",
      },
    ])

    addToken2022(cluster, [{ extension: "permanentDelegate", state: { delegate: null } }])
    const none = await risk()
    expect(inArea(none, "funds")).toEqual([])
    expect(none.controllers).toContainEqual({ role: "permanent_delegate", address: null, kind: "nobody" })
  })

  test("new accounts that start frozen are high, and accounts that start initialized say nothing", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [{ extension: "defaultAccountState", state: { accountState: "frozen" } }], {
      freezeAuthority: FREEZE_KEY,
    })
    expect(inArea(await risk(), "blocklist")).toMatchObject([
      { severity: "high", finding: "any holder's account can be frozen" },
      { severity: "high", finding: "new token accounts start frozen", evidence: { account_state: "frozen" } },
    ])

    addToken2022(cluster, [{ extension: "defaultAccountState", state: { accountState: "initialized" } }])
    expect(inArea(await risk(), "blocklist")).toEqual([])
  })

  test("a token that cannot be transferred is high", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [{ extension: "nonTransferable" }])
    expect(inArea(await risk(), "trading")).toMatchObject([
      { severity: "high", finding: "the token cannot be transferred" },
    ])
  })

  test("a pause: paused now, or an authority that can pause; neither with no authority", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [{ extension: "pausableConfig", state: { authority: OTHER_KEY, paused: true } }])
    expect(inArea(await risk(), "pause")).toMatchObject([
      { severity: "high", finding: "transfers are paused now", evidence: { paused: true, pause_authority: OTHER_KEY } },
    ])

    addToken2022(cluster, [{ extension: "pausableConfig", state: { authority: OTHER_KEY, paused: false } }])
    expect(inArea(await risk(), "pause")).toMatchObject([{ severity: "high", finding: "transfers can be paused" }])

    addToken2022(cluster, [{ extension: "pausableConfig", state: { authority: null, paused: false } }])
    expect(inArea(await risk(), "pause")).toEqual([])
  })
})

describe("risk: a transfer hook", () => {
  test("a hook program that can be upgraded is high, with its upgrade authority and a note", async () => {
    const { cluster, risk } = setupRisk()
    addUpgradeableProgram(cluster, HOOK_PROGRAM, { programData: PROGRAM_DATA, authority: OTHER_KEY, slot: 5n })
    addToken2022(cluster, [{ extension: "transferHook", state: { authority: MINT_KEY, programId: HOOK_PROGRAM } }])

    const result = await risk()

    expect(inArea(result, "trading")).toMatchObject([
      {
        severity: "high",
        finding: "every transfer runs another program, which can block it",
        evidence: {
          program: HOOK_PROGRAM,
          program_read: true,
          loader: "bpf_upgradeable",
          upgradeable: true,
          upgrade_authority: OTHER_KEY,
          note: expect.stringContaining("can change what transfers do"),
          transfer_hook_authority: MINT_KEY,
        },
      },
    ])
    expect(cluster.requestsOf("getMultipleAccounts").map((params) => params[0])).toContainEqual([HOOK_PROGRAM])
  })

  test("a hook program that cannot be upgraded has no note, and one that is missing is an unknown", async () => {
    const { cluster, risk } = setupRisk()
    addUpgradeableProgram(cluster, HOOK_PROGRAM, { programData: PROGRAM_DATA, authority: null, slot: 5n })
    addToken2022(cluster, [{ extension: "transferHook", state: { authority: null, programId: HOOK_PROGRAM } }])
    const fixed = await risk()
    const [finding] = inArea(fixed, "trading")
    expect(finding?.evidence).toMatchObject({ upgradeable: false, upgrade_authority: null })
    expect(finding?.evidence).not.toHaveProperty("note")

    addToken2022(cluster, [{ extension: "transferHook", state: { authority: null, programId: OTHER_PROGRAM } }])
    const missing = await risk()
    expect(inArea(missing, "trading")).toMatchObject([{ severity: "high", evidence: { program_read: false } }])
    expect(missing.unknowns).toContainEqual(expect.stringContaining(`${OTHER_PROGRAM} can be upgraded`))
  })

  test("a hook program whose read fails is an unknown, never read as one that cannot be upgraded", async () => {
    const { cluster, risk } = setupRisk()
    addUpgradeableProgram(cluster, HOOK_PROGRAM, { programData: PROGRAM_DATA, authority: OTHER_KEY, slot: 5n })
    addToken2022(cluster, [{ extension: "transferHook", state: { authority: null, programId: HOOK_PROGRAM } }])
    let reads = 0
    cluster.onRequest = (request) => {
      if (request.method === "getMultipleAccounts" && ++reads === 2) {
        cluster.inject("getMultipleAccounts", { error: { code: -32005, message: "Node is unhealthy" } })
      }
    }

    const result = await risk()

    expect(inArea(result, "trading")).toMatchObject([{ severity: "high", evidence: { program_read: false } }])
    expect(inArea(result, "trading")[0]?.evidence).not.toHaveProperty("upgradeable")
    expect(result.unknowns).toContainEqual(expect.stringContaining("the read failed"))
  })

  test("a hook with no program but an authority is medium", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [{ extension: "transferHook", state: { authority: MINT_KEY, programId: null } }])
    expect(inArea(await risk(), "trading")).toMatchObject([
      { severity: "medium", finding: "a transfer hook can be added", evidence: { transfer_hook_authority: MINT_KEY } },
    ])
  })
})

describe("risk: supply, confidentiality and metadata extensions", () => {
  test("a mint that can be closed, and an amount shown by a rate or a multiplier, are medium", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [
      { extension: "mintCloseAuthority", state: { closeAuthority: OTHER_KEY } },
      { extension: "interestBearingConfig", state: { rateAuthority: MINT_KEY, currentRate: 500 } },
      { extension: "scaledUiAmountConfig", state: { authority: FREEZE_KEY, multiplier: "1.5", newMultiplier: "2" } },
    ])

    const supply = inArea(await risk(), "supply")

    expect(supply).toMatchObject([
      { severity: "medium", finding: "the mint can be closed", evidence: { close_authority: OTHER_KEY } },
      { severity: "medium", evidence: { rate_authority: MINT_KEY, current_rate: 500 } },
      { severity: "medium", evidence: { scaled_ui_amount_authority: FREEZE_KEY, multiplier: "1.5" } },
    ])
    expect(supply[1]?.finding).toBe("the amount shown changes with a rate or multiplier that can be set")
  })

  test("confidential transfers are low, once for all their extensions", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [
      { extension: "confidentialTransferMint", state: { authority: null, autoApproveNewAccounts: true } },
      { extension: "confidentialTransferFeeConfig", state: {} },
    ])
    expect(inArea(await risk(), "trading")).toEqual([
      {
        severity: "low",
        area: "trading",
        finding: "balances and amounts can be hidden",
        evidence: { extensions: ["confidentialTransferMint", "confidentialTransferFeeConfig"] },
        confidence: "high",
      },
    ])
  })

  test("metadata that an update authority can change, in the mint itself or by its pointer, is low", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [
      { extension: "metadataPointer", state: { authority: MINT_KEY, metadataAddress: MINT } },
      {
        extension: "tokenMetadata",
        state: { updateAuthority: OTHER_KEY, mint: MINT, name: "N", symbol: "S", uri: "u", additionalMetadata: [] },
      },
    ])

    const result = await risk()

    expect(inArea(result, "metadata")).toMatchObject([
      { severity: "low", evidence: { metadata_pointer_authority: MINT_KEY, metadata_address: MINT } },
      { severity: "low", evidence: { source: "token_2022", update_authority: OTHER_KEY } },
    ])
    expect(result.name).toBe("N")
  })

  test("any other extension is an info finding that names it, with its state", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [{ extension: "groupPointer", state: { authority: null, groupAddress: MINT } }])
    expect(inArea(await risk(), "code")).toEqual([
      {
        severity: "info",
        area: "code",
        finding: "groupPointer is on",
        evidence: { extension: "groupPointer", state: { authority: null, groupAddress: MINT } },
        confidence: "high",
      },
    ])
  })

  test("an extension whose state is not what the node writes is an unknown, and the others are still read", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [{ extension: "pausableConfig", state: { paused: "yes" } }, { extension: "nonTransferable" }])

    const result = await risk()

    expect(result.unknowns).toContainEqual("the pausableConfig extension has a state this read cannot read")
    expect(inArea(result, "pause")).toEqual([])
    expect(inArea(result, "trading")).toHaveLength(1)
  })
})
