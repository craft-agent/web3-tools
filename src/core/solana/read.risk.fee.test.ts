import { beforeEach, describe, expect, test } from "bun:test"
import { resetPriceCache } from "../prices/cache"
import { addToken2022, configOf, FREEZE_KEY, inArea, MINT, MINT_KEY, setupRisk } from "./read.risk.fixtures"

beforeEach(resetPriceCache)

const CURRENT_EPOCH = 20n

const fee = (basisPoints: number, maximumFee: string, epoch: number) => ({
  epoch,
  transferFeeBasisPoints: basisPoints,
  maximumFee,
})

/** A mint with a transfer fee config of these settings, on a cluster in epoch 20. */
function setup(state: Record<string, unknown>) {
  const rig = setupRisk()
  rig.cluster.epoch = CURRENT_EPOCH
  addToken2022(rig.cluster, [{ extension: "transferFeeConfig", state }])
  return rig
}

describe("risk: a transfer fee, by the epoch the cluster is in", () => {
  test("the newer fee from its epoch on is in force: high, with its basis points, maximum and epoch, and who sets and collects it", async () => {
    const { cluster, risk } = setup({
      transferFeeConfigAuthority: MINT_KEY,
      withdrawWithheldAuthority: FREEZE_KEY,
      olderTransferFee: fee(50, "1", 5),
      newerTransferFee: fee(100, "5000", 20),
    })

    const result = await risk()

    expect(inArea(result, "fees")).toEqual([
      {
        severity: "high",
        area: "fees",
        finding: "a fee is taken from every transfer",
        evidence: {
          epoch: "20",
          basis_points: 100,
          maximum_fee: "5000",
          current_epoch: "20",
          scheduled_transfer_fee: null,
        },
        confidence: "high",
      },
    ])
    expect(result.controllers).toContainEqual({ role: "transfer_fee_authority", address: MINT_KEY, kind: "key" })
    expect(result.controllers).toContainEqual({ role: "withdraw_withheld_authority", address: FREEZE_KEY, kind: "key" })
  })

  test("the epoch is read once, at confirmed and with no slot, since its answer has no context", async () => {
    const { cluster, risk } = setup({ olderTransferFee: fee(100, "5", 5) })

    const result = await risk()

    expect(cluster.requestsOf("getEpochInfo")).toEqual([[{ commitment: "confirmed" }]])
    expect(configOf(cluster.requestsOf("getEpochInfo")[0])).not.toHaveProperty("minContextSlot")
    expect(result.slot).toEqual({ slot: "2000", slots: null })
  })

  test("a mint with no transfer fee config does not read the epoch", async () => {
    const { cluster, risk } = setupRisk()
    addToken2022(cluster, [{ extension: "nonTransferable" }])
    await risk()
    expect(cluster.requestsOf("getEpochInfo")).toEqual([])
  })

  test("the older fee is in force before the newer one's epoch, and the newer one is shown as scheduled", async () => {
    const { risk } = setup({ olderTransferFee: fee(100, "5000", 5), newerTransferFee: fee(250, "9", 30) })
    expect(inArea(await risk(), "fees")).toMatchObject([
      {
        severity: "high",
        finding: "a fee is taken from every transfer",
        evidence: {
          epoch: "5",
          basis_points: 100,
          maximum_fee: "5000",
          scheduled_transfer_fee: { epoch: "30", basis_points: 250, maximum_fee: "9" },
        },
      },
    ])
  })

  test("a lowered fee, older above 0 and newer 0 in force, is no high finding; an authority that can raise it is medium", async () => {
    const lowered = { olderTransferFee: fee(100, "5000", 5), newerTransferFee: fee(0, "0", 10) }
    const { risk } = setup(lowered)
    expect(inArea(await risk(), "fees")).toEqual([])

    const withAuthority = setup({ transferFeeConfigAuthority: MINT_KEY, ...lowered })
    expect(inArea(await withAuthority.risk(), "fees")).toMatchObject([
      {
        severity: "medium",
        finding: "a transfer fee can be turned on",
        evidence: {
          current_epoch: "20",
          transfer_fee_authority: MINT_KEY,
          transfer_fee_in_force: { epoch: "10", basis_points: 0, maximum_fee: "0" },
        },
      },
    ])
  })

  test("a fee scheduled for a later epoch, with none in force, is high; at its epoch it is in force", async () => {
    const state = { olderTransferFee: fee(0, "0", 5), newerTransferFee: fee(250, "9", 30) }
    const { cluster, risk } = setup(state)

    expect(inArea(await risk(), "fees")).toEqual([
      {
        severity: "high",
        area: "fees",
        finding: "a transfer fee starts at a later epoch",
        evidence: {
          epoch: "30",
          basis_points: 250,
          maximum_fee: "9",
          current_epoch: "20",
          scheduled_transfer_fee: { epoch: "30", basis_points: 250, maximum_fee: "9" },
          transfer_fee_in_force: { epoch: "5", basis_points: 0, maximum_fee: "0" },
        },
        confidence: "high",
      },
    ])

    cluster.epoch = 30n
    expect(inArea(await risk(), "fees")).toMatchObject([
      { severity: "high", finding: "a fee is taken from every transfer", evidence: { epoch: "30", basis_points: 250 } },
    ])
  })

  test("no fee and no scheduled one: an authority that can turn one on is medium, and without one nothing is said", async () => {
    const settings = { olderTransferFee: fee(0, "0", 5), newerTransferFee: fee(0, "0", 10) }
    const withAuthority = setup({ transferFeeConfigAuthority: MINT_KEY, ...settings })
    expect(inArea(await withAuthority.risk(), "fees")).toMatchObject([
      { severity: "medium", finding: "a transfer fee can be turned on", confidence: "high" },
    ])

    const without = setup(settings)
    expect(inArea(await without.risk(), "fees")).toEqual([])
  })

  test("basis points with a maximum of 0 charge nothing", async () => {
    const { risk } = setup({ newerTransferFee: fee(100, "0", 10) })
    expect(inArea(await risk(), "fees")).toEqual([])
  })
})

describe("risk: a transfer fee when the epoch cannot be read", () => {
  test("a fee in either setting is high at medium confidence, and the failed read is an unknown", async () => {
    const { cluster, risk } = setup({ olderTransferFee: fee(100, "5000", 5), newerTransferFee: fee(0, "0", 10) })
    cluster.inject("getEpochInfo", { error: { code: -32005, message: "Node is unhealthy" } })

    const result = await risk()

    expect(inArea(result, "fees")).toMatchObject([
      {
        severity: "high",
        finding: "a fee is taken from transfers, now or from a later epoch",
        evidence: { basis_points: 100, maximum_fee: "5000" },
        confidence: "medium",
      },
    ])
    expect(result.unknowns).toContainEqual(
      expect.stringMatching(/which transfer fee is in force: the current epoch was not read \(.*Node is unhealthy/),
    )
  })

  test("a config with no fee in either setting is the same finding as with the epoch, and still names the failed read", async () => {
    const { cluster, risk } = setup({
      transferFeeConfigAuthority: MINT_KEY,
      olderTransferFee: fee(0, "0", 5),
      newerTransferFee: fee(0, "0", 10),
    })
    cluster.inject("getEpochInfo", { error: { code: -32005, message: "Node is unhealthy" } })

    const result = await risk()

    expect(inArea(result, "fees")).toMatchObject([{ severity: "medium", finding: "a transfer fee can be turned on" }])
    expect(result.unknowns).toContainEqual(expect.stringContaining("the current epoch was not read"))
    expect(result.token).toBe(MINT)
  })
})
