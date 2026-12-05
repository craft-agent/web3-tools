import { afterEach, describe, expect, test } from "bun:test"
import { measureOf } from "../grant/match"
import { MODIFY_BOUNDS } from "./modify.bounds"
import { OID_GOLD, OID_REDUCE, OID_SPOT, makeModifyRig, modifyArgs, type ModifyRig } from "./modify.testing"
import { SPOT_EXPOSURE } from "./order.bounds"
import { MEASURING_READS, cleanGrantRigs, infoTypes } from "./order.grants.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanGrantRigs)

/** What `modifyArgs()` measures as on a fresh rig: the order is replaced by one worth 100.2 (the mark is above its price of 99), and the account holds 300 in open orders, of which the replaced one's 100 is taken off. */
const BASE = { market: "testnet/perp/BTC", notional: 101, increase: true, leverage: 20, exposure: 301 }

function measureCall(rig: ModifyRig, changes: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return rig.tool.measure!(rig.tool.input.parse(modifyArgs(changes)), rig.ctx) as Promise<Record<string, unknown>>
}

const REDUCE = { oid: OID_REDUCE, price: "140", size: "0.5" }
const SPOT = { coin: "@107", oid: OID_SPOT, price: "1.45", size: "10" }

describe("the bounds web3_hyperliquid_modify publishes", () => {
  test("five, of the kinds a grant can check, and their descriptions hold no URL", () => {
    expect(Object.entries(MODIFY_BOUNDS).map(([name, bound]) => [name, bound.kind])).toEqual([
      ["market", "prefix"],
      ["notional", "max"],
      ["increase", "allow"],
      ["leverage", "max"],
      ["exposure", "max"],
    ])
    for (const bound of Object.values(MODIFY_BOUNDS)) {
      expect(bound.description.length).toBeGreaterThan(40)
      expect(bound.description).not.toMatch(/https?:|\.xyz|api\.hyperliquid|\/exchange|\/info/i)
    }
    expect(MODIFY_BOUNDS.market).toMatchObject({ separator: "/" })
    expect(MODIFY_BOUNDS.market.description).toContain("a modify may be on")
    expect(MODIFY_BOUNDS.increase.description).toContain("covers only modifies of reduce-only orders")
    expect(MODIFY_BOUNDS.exposure.description).toContain("except the one the modify replaces")
  })

  test("the tool declares them, and a measure in the shape a grant reads", async () => {
    const rig = makeModifyRig()
    expect(rig.tool.bounds).toBe(MODIFY_BOUNDS)
    const measure = await measureCall(rig)
    expect(Object.keys(measure)).toEqual(["market", "notional", "increase", "leverage", "exposure"])
    expect(measureOf(MODIFY_BOUNDS, measure)).toEqual(BASE)
  })
})

describe("what a modify is measured as", () => {
  test("notional is the new order's: its size times the higher of its price and the market's, rounded up", async () => {
    const rig = makeModifyRig()
    expect(await measureCall(rig, { price: "99", size: "2" })).toMatchObject({ notional: 201 })
    expect(await measureCall(rig, { price: "105", size: "1" })).toMatchObject({ notional: 105 })
    rig.fake.testnet.market.setPrices("BTC", { midPx: "10", markPx: "10" })
    expect(await measureCall(rig, { price: "10.01", size: "1" })).toMatchObject({ notional: 11 })
  })

  test("increase is true for an order that can add exposure, and false for a reduce-only one on a perp", async () => {
    const rig = makeModifyRig()
    expect(await measureCall(rig)).toMatchObject({ increase: true })
    expect(await measureCall(rig, { price: "99", size: "0.5" })).toMatchObject({ increase: true })
    expect(await measureCall(rig, REDUCE)).toMatchObject({ increase: false })
    expect(await measureCall(rig, SPOT)).toMatchObject({ increase: true })
  })

  test("leverage is the account's setting for the market, read once, and 1 for a spot pair", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.account(OWNER).setLeverage("BTC", { type: "isolated", value: 5 })
    expect(await measureCall(rig)).toMatchObject({ leverage: 5 })
    rig.fake.testnet.account(OWNER).setLeverage("xyz:GOLD", { type: "cross", value: 3 })
    expect(await measureCall(rig, { coin: "xyz:GOLD", oid: OID_GOLD })).toMatchObject({
      market: "testnet/dex/xyz/GOLD",
      leverage: 3,
    })
    expect(await measureCall(rig, SPOT)).toMatchObject({ leverage: 1 })
  })
})

describe("exposure, with the order that is replaced taken off", () => {
  test("the new order replaces the old one's value: a bigger one adds the difference, a smaller one takes it off", async () => {
    const rig = makeModifyRig()
    expect(await measureCall(rig, { price: "99", size: "3" })).toMatchObject({ exposure: 501 })
    expect(await measureCall(rig, { price: "50", size: "1" })).toMatchObject({ exposure: 301 })
    rig.fake.testnet.market.setPrices("BTC", { midPx: "10", markPx: "10" })
    expect(await measureCall(rig, { price: "5", size: "3" })).toMatchObject({ exposure: 230 })
  })

  test("adds the value of the positions on the order's dex, whoever opened them", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.account(OWNER).addPosition("BTC", { size: "1", value: "1000" })
    rig.fake.testnet.account(OWNER).addPosition("xyz:GOLD", { size: "1", value: "7000" })
    expect(await measureCall(rig)).toMatchObject({ exposure: 1301 })
  })

  test("a reduce-only order adds nothing, and takes nothing off, since it was never counted", async () => {
    const rig = makeModifyRig()
    expect(await measureCall(rig, REDUCE)).toMatchObject({ notional: 70, exposure: 300 })
    rig.fake.testnet.account(OWNER).addPosition("BTC", { size: "1", value: "1000" })
    expect(await measureCall(rig, { ...REDUCE, size: "0.1" })).toMatchObject({ exposure: 1300 })
  })

  test("a spot order is measured past any bound, and reads nothing of the account", async () => {
    const rig = makeModifyRig()
    const before = infoTypes(rig).length
    const measure = await measureCall(rig, SPOT)
    expect(measure).toEqual({
      market: "testnet/spot/@107",
      notional: 15,
      increase: true,
      leverage: 1,
      exposure: SPOT_EXPOSURE,
    })
    expect(measureOf(MODIFY_BOUNDS, measure)).toBeDefined()
    expect(
      infoTypes(rig)
        .slice(before)
        .filter((type) => MEASURING_READS.includes(type ?? "")),
    ).toEqual([])
  })
})

describe("what a measure costs, and fails as", () => {
  test("a perp: its listing, the order and the three reads of an order's measure", async () => {
    const rig = makeModifyRig()
    const before = infoTypes(rig).length
    await measureCall(rig)
    expect(infoTypes(rig).slice(before).sort()).toEqual([
      "activeAssetData",
      "clearinghouseState",
      "frontendOpenOrders",
      "metaAndAssetCtxs",
      "orderStatus",
    ])
  })

  test.each(MEASURING_READS)(
    "%s: is thrown as the read's own error, which leaves the call with no measure",
    async (type) => {
      const rig = makeModifyRig()
      rig.fake.inject("testnet", type, { json: { unexpected: true } }, { once: true })
      await expect(measureCall(rig)).rejects.toMatchObject({ code: "upstream_error" })
      rig.fake.inject("testnet", type, { status: 429 }, { once: true })
      await expect(measureCall(rig)).rejects.toMatchObject({ code: "rate_limited" })
      expect(await measureCall(rig)).toEqual(BASE)
    },
  )

  test("an order that is not open has no measure, since the gate refuses it", async () => {
    await expect(measureCall(makeModifyRig(), { oid: 4242 })).rejects.toMatchObject({ code: "not_found" })
  })
})
