import { afterEach, describe, expect, test } from "bun:test"
import { effectOf } from "./effect"
import { buildLeverage } from "./leverage.build"
import { cleanLeverageRigs, ISO_ONLY_ASSET, leverageArgs, makeLeverageRig, marginArgs } from "./leverage.testing"
import { venueEnv } from "./write"
import { OWNER } from "./write.fixtures"

afterEach(cleanLeverageRigs)

/** The action the fake's exchange received at its `place`-th post. */
const postedAction = (rig: ReturnType<typeof makeLeverageRig>, place = 0) =>
  (rig.posts()[place]?.body as { action: Record<string, unknown> }).action

describe("what a leverage change signs", () => {
  test.each([
    ["cross", leverageArgs({ leverage: 5 }), { asset: 0, isCross: true, leverage: 5 }],
    ["isolated", leverageArgs({ leverage: 3, mode: "isolated" }), { asset: 0, isCross: false, leverage: 3 }],
    ["the market's maximum", leverageArgs({ leverage: 20 }), { asset: 0, isCross: true, leverage: 20 }],
    ["one", leverageArgs({ coin: "ETH", leverage: 1 }), { asset: 1, isCross: true, leverage: 1 }],
  ])("%s is one updateLeverage with its keys in the venue's order", async (_what, args, fields) => {
    const rig = makeLeverageRig()
    await rig.invoke(args)
    const action = postedAction(rig)
    expect(action).toEqual({ type: "updateLeverage", ...fields })
    expect(Object.keys(action)).toEqual(["type", "asset", "isCross", "leverage"])
  })

  test("a builder dex's market is signed on the asset id of its dex", async () => {
    const rig = makeLeverageRig()
    await rig.invoke(leverageArgs({ coin: "GOLD", dex: "xyz", leverage: 2 }))
    await rig.invoke(leverageArgs({ coin: "iso:ONLY", leverage: 2, mode: "isolated" }))
    expect(postedAction(rig)).toMatchObject({ asset: 110_000 })
    expect(postedAction(rig, 1)).toMatchObject({ asset: ISO_ONLY_ASSET })
  })
})

describe("what a margin change signs", () => {
  test.each([
    ["added", marginArgs({ amount: "1.5" }), 1_500_000],
    ["removed", marginArgs({ amount: "1.5", direction: "remove" }), -1_500_000],
    ["added to the millionth", marginArgs({ amount: "0.000001" }), 1],
    ["removed to the millionth", marginArgs({ amount: "20.000001", direction: "remove" }), -20_000_001],
    ["a whole number", marginArgs({ amount: "7" }), 7_000_000],
    ["many decimals that end in zeros", marginArgs({ amount: "3.250000" }), 3_250_000],
  ])("%s is one updateIsolatedMargin of the exact millionths, buying side up", async (_what, args, ntli) => {
    const rig = makeLeverageRig()
    await rig.invoke(args)
    const action = postedAction(rig)
    expect(action).toEqual({ type: "updateIsolatedMargin", asset: 1, isBuy: true, ntli })
    expect(Object.keys(action)).toEqual(["type", "asset", "isBuy", "ntli"])
  })

  test("a builder dex's market is signed on its asset id, in that dex's own token", async () => {
    const rig = makeLeverageRig()
    await rig.invoke(marginArgs({ coin: "xyz:GOLD", amount: "2" }))
    await rig.invoke(marginArgs({ coin: "iso:ONLY", amount: "2" }))
    expect(postedAction(rig)).toMatchObject({ asset: 110_000, ntli: 2_000_000 })
    expect(postedAction(rig, 1)).toMatchObject({ asset: ISO_ONLY_ASSET, ntli: 2_000_000 })
  })

  test("the largest amount the action carries is signed exactly", async () => {
    const rig = makeLeverageRig()
    rig.fake.testnet.account(OWNER).moveIsolatedMargin("ETH", "9007199254")
    await rig.invoke(marginArgs({ amount: "9007199254.740991", direction: "remove" }))
    expect(postedAction(rig)).toMatchObject({ ntli: -Number.MAX_SAFE_INTEGER })
  })
})

describe("what a change records and is", () => {
  test("a leverage change records the leverage, a margin change the millionths, each under the market's coin", async () => {
    const rig = makeLeverageRig()
    await rig.invoke(leverageArgs({ coin: "xyz:GOLD", leverage: 3, mode: "isolated" }))
    await rig.invoke(marginArgs({ coin: "xyz:GOLD", amount: "1.25", direction: "remove" }))
    expect(await rig.rows()).toMatchObject([
      { family: "hyperliquid", chain: "testnet", kind: "leverage", recipient: "xyz:GOLD", amount: "3", token: null },
      {
        family: "hyperliquid",
        chain: "testnet",
        kind: "margin",
        recipient: "xyz:GOLD",
        amount: "1250000",
        token: null,
      },
    ])
  })

  test("its effect is increase for every leverage change and for margin removed, and reduce for margin added", async () => {
    const rig = makeLeverageRig()
    const env = venueEnv("testnet", rig.ctx, { fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })
    const effects = async (args: Record<string, unknown>) =>
      effectOf((await buildLeverage(rig.tool.input.parse(args), env)).action)
    expect(await effects(leverageArgs())).toBe("increase")
    expect(await effects(leverageArgs({ leverage: 1, mode: "isolated" }))).toBe("increase")
    expect(await effects(marginArgs({ direction: "remove" }))).toBe("increase")
    expect(await effects(marginArgs())).toBe("reduce")
  })
})
