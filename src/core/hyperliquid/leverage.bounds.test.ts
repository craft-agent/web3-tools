import { afterEach, describe, expect, test } from "bun:test"
import { measureOf } from "../grant/match"
import { LEVERAGE_BOUNDS } from "./leverage.bounds"
import { cleanLeverageRigs, leverageArgs, makeLeverageRig, marginArgs, type LeverageRig } from "./leverage.testing"
import { cleanGrantRigs, infoTypes } from "./order.grants.testing"

afterEach(() => {
  cleanGrantRigs()
  cleanLeverageRigs()
})

/** The measure of a call, as the grant check takes it. */
function measureCall(rig: LeverageRig, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return rig.tool.measure!(rig.tool.input.parse(args), rig.ctx) as Promise<Record<string, unknown>>
}

describe("the bounds web3_hyperliquid_leverage publishes", () => {
  test("four, of the kinds a grant can check, and their descriptions hold no URL", () => {
    expect(Object.entries(LEVERAGE_BOUNDS).map(([name, bound]) => [name, bound.kind])).toEqual([
      ["market", "prefix"],
      ["leverage", "max"],
      ["margin", "max"],
      ["increase", "allow"],
    ])
    for (const bound of Object.values(LEVERAGE_BOUNDS)) {
      expect(bound.description.length).toBeGreaterThan(40)
      expect(bound.description).not.toMatch(/https?:|\.xyz|api\.hyperliquid|\/exchange|\/info/i)
    }
    expect(LEVERAGE_BOUNDS.market).toMatchObject({ separator: "/" })
    expect(LEVERAGE_BOUNDS.market.description).toContain("a leverage or margin change may be on")
    expect(LEVERAGE_BOUNDS.margin.description).toContain("rounded up")
    expect(LEVERAGE_BOUNDS.increase.description).toContain("covers only adding isolated margin")
  })

  test("the tool declares them, and a measure in the shape a grant reads", async () => {
    const rig = makeLeverageRig()
    expect(rig.tool.bounds).toBe(LEVERAGE_BOUNDS)
    const measure = await measureCall(rig, leverageArgs())
    expect(Object.keys(measure)).toEqual(["market", "leverage", "margin", "increase"])
    expect(measureOf(LEVERAGE_BOUNDS, measure)).toEqual({
      market: "testnet/perp/BTC",
      leverage: 5,
      margin: 0,
      increase: true,
    })
  })
})

describe("what each kind of change measures as", () => {
  test.each([
    ["a leverage change, cross", leverageArgs({ leverage: 12 }), { leverage: 12, margin: 0, increase: true }],
    [
      "a leverage change, isolated",
      leverageArgs({ leverage: 1, mode: "isolated" }),
      { leverage: 1, margin: 0, increase: true },
    ],
    ["margin added", marginArgs({ amount: "400" }), { leverage: 0, margin: 0, increase: false }],
    [
      "margin removed, whole",
      marginArgs({ amount: "7", direction: "remove" }),
      { leverage: 0, margin: 7, increase: true },
    ],
    [
      "margin removed, rounded up",
      marginArgs({ amount: "7.000001", direction: "remove" }),
      { leverage: 0, margin: 8, increase: true },
    ],
    [
      "margin removed, below one unit",
      marginArgs({ amount: "0.000001", direction: "remove" }),
      { leverage: 0, margin: 1, increase: true },
    ],
    [
      "margin removed, with trailing zeros",
      marginArgs({ amount: "7.500000", direction: "remove" }),
      { leverage: 0, margin: 8, increase: true },
    ],
  ])("%s", async (_what, args, measured) => {
    expect(await measureCall(makeLeverageRig(), args)).toMatchObject(measured)
  })

  test("the market is measured by its own path, a builder dex's too", async () => {
    const rig = makeLeverageRig()
    expect(await measureCall(rig, marginArgs({ coin: "xyz:GOLD" }))).toMatchObject({ market: "testnet/dex/xyz/GOLD" })
    expect(await measureCall(rig, leverageArgs({ coin: "iso:LOW", leverage: 3, mode: "isolated" }))).toMatchObject({
      market: "testnet/dex/iso/LOW",
    })
  })
})

describe("what a measure costs", () => {
  test("a leverage change reads only the listing, and a margin change the listing and the position", async () => {
    const rig = makeLeverageRig()
    const read = async (args: Record<string, unknown>) => {
      const before = infoTypes(rig).length
      await measureCall(rig, args)
      return infoTypes(rig).slice(before).sort()
    }
    expect(await read(leverageArgs())).toEqual(["metaAndAssetCtxs"])
    expect(await read(marginArgs())).toEqual(["clearinghouseState", "metaAndAssetCtxs"])
    expect(await read(marginArgs({ coin: "iso:ONLY" }))).toEqual([
      "clearinghouseState",
      "metaAndAssetCtxs",
      "perpDexs",
      "spotMeta",
    ])
  })

  test("a call the gate refuses has no measure, and a position that cannot be read leaves none", async () => {
    const rig = makeLeverageRig()
    await expect(measureCall(rig, leverageArgs({ leverage: 21 }))).rejects.toMatchObject({ code: "invalid_argument" })
    rig.fake.inject("testnet", "clearinghouseState", { status: 429 }, { once: true })
    await expect(measureCall(rig, marginArgs())).rejects.toMatchObject({ code: "rate_limited" })
    expect(await measureCall(rig, marginArgs())).toMatchObject({ margin: 0 })
  })
})
