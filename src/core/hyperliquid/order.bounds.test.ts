import { afterEach, describe, expect, test } from "bun:test"
import { measureOf as grantMeasureOf } from "../grant/match"
import { parseDecimal, type Decimal } from "./decimal"
import { ORDER_BOUNDS } from "./order.bounds"
import { orderWorth } from "./order.exposure"
import {
  BASE_MEASURE,
  MEASURING_READS,
  cleanGrantRigs,
  grantedRig,
  hold,
  infoTypes,
  measureCall,
} from "./order.grants.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanGrantRigs)

const decimal = (text: string): Decimal => parseDecimal(text)!

describe("the bounds web3_hyperliquid_order publishes", () => {
  test("four, of the kinds a grant can check, and their descriptions hold no URL", () => {
    expect(Object.entries(ORDER_BOUNDS).map(([name, bound]) => [name, bound.kind])).toEqual([
      ["market", "prefix"],
      ["notional", "max"],
      ["leverage", "max"],
      ["exposure", "max"],
    ])
    for (const bound of Object.values(ORDER_BOUNDS)) {
      expect(bound.description.length).toBeGreaterThan(40)
      expect(bound.description).not.toMatch(/https?:|\.xyz|api\.hyperliquid|\/exchange|\/info/i)
    }
    expect(ORDER_BOUNDS.market).toMatchObject({ separator: "/" })
    expect(ORDER_BOUNDS.market.description).toContain("an order may be on")
  })

  test("the tool declares them, and a measure in the shape a grant reads", async () => {
    const rig = await grantedRig(null)
    expect(rig.tool.bounds).toBe(ORDER_BOUNDS)
    const measure = await measureCall(rig)
    expect(Object.keys(measure)).toEqual(["market", "notional", "leverage", "exposure"])
    expect(grantMeasureOf(ORDER_BOUNDS, measure)).toEqual(BASE_MEASURE)
  })
})

describe("what an order is worth", () => {
  test("is its size times the higher of its price and the market's: a buy or a sell below the market is measured at it", () => {
    const prices = { mark: decimal("100.2"), mid: decimal("100.25") }
    const worth = (price: string, size = "2") => orderWorth({ size, price, prices })
    expect(worth("99")).toEqual({ units: 2004n, scale: 1 })
    expect(worth("50")).toEqual({ units: 2004n, scale: 1 })
    expect(worth("105")).toEqual({ units: 210n, scale: 0 })
  })

  test("the mid stands for a market with no mark, and the order's own price for one with neither", () => {
    expect(orderWorth({ size: "1", price: "99", prices: { mark: null, mid: decimal("100.25") } })).toEqual({
      units: 10025n,
      scale: 2,
    })
    expect(orderWorth({ size: "3", price: "99", prices: { mark: null, mid: null } })).toEqual({ units: 297n, scale: 0 })
  })
})

describe("notional, in whole units of the quote token", () => {
  test.each([
    ["a buy below the market", { price: "99", size: "2" }, 201],
    ["a sell below the market", { side: "sell", price: "90" }, 101],
    ["a buy above it", { price: "105" }, 105],
    ["a size that makes a whole number", { price: "100", size: "10" }, 1002],
  ])("%s", async (_what, changes, notional) => {
    const rig = await grantedRig(null)
    expect(await measureCall(rig, changes)).toMatchObject({ notional })
  })

  test("a fraction is rounded up and never down, exact to the last decimal", async () => {
    const rig = await grantedRig(null)
    rig.fake.testnet.market.setPrices("BTC", { midPx: "10", markPx: "10" })
    expect(await measureCall(rig, { price: "10.01" })).toMatchObject({ notional: 11 })
    expect(await measureCall(rig, { price: "10", size: "1.0001" })).toMatchObject({ notional: 11 })
    expect(await measureCall(rig, { price: "10", size: "1" })).toMatchObject({ notional: 10 })
    rig.fake.testnet.market.setPrices("BTC", { markPx: "10.0000001" })
    expect(await measureCall(rig, { price: "10" })).toMatchObject({ notional: 11 })
  })

  test("a perp of a dex that holds its margin in another token is a number of that token", async () => {
    const rig = await grantedRig(null)
    rig.fake.testnet
      .addToken({ name: "USDH", index: 360 })
      .addDex({ name: "abc", collateralToken: 360, markets: ["ONE"] })
    expect(await measureCall(rig, { coin: "abc:ONE" })).toEqual({
      market: "testnet/dex/abc/ONE",
      notional: 101,
      leverage: 20,
      exposure: 101,
    })
  })

  test("a spot order is worth its size in the base token times the higher of its price and the pair's", async () => {
    const rig = await grantedRig(null)
    expect(await measureCall(rig, { coin: "PURR/USDC", price: "1.4", size: "10" })).toMatchObject({ notional: 15 })
    expect(await measureCall(rig, { coin: "@107", price: "1.6", size: "10" })).toMatchObject({ notional: 16 })
    rig.fake.testnet.addPair({ base: "PURR", quote: "USDC", index: 108, noCtx: true })
    expect(await measureCall(rig, { coin: "@108", price: "1.4", size: "10" })).toMatchObject({ notional: 14 })
  })

  test("legs add nothing", async () => {
    const rig = await grantedRig(null)
    expect(await measureCall(rig, { tp: "110", sl: "90" })).toEqual(await measureCall(rig))
  })
})

describe("leverage, as the account has set it", () => {
  test("the venue's setting for the market, cross or isolated, with no position", async () => {
    const rig = await grantedRig(null)
    expect(await measureCall(rig)).toMatchObject({ leverage: 20 })
    rig.fake.testnet.account(OWNER).setLeverage("BTC", { type: "isolated", value: 5 })
    expect(await measureCall(rig)).toMatchObject({ leverage: 5 })
    expect(await measureCall(rig, { coin: "ETH" })).toMatchObject({ leverage: 20 })
  })

  test("with a position the same read gives the position's leverage, so there is one source", async () => {
    const rig = await grantedRig(null)
    rig.fake.testnet
      .account(OWNER)
      .addPosition("BTC", { size: "1", value: "100", leverage: { type: "cross", value: 7 } })
    expect(await measureCall(rig)).toMatchObject({ leverage: 7 })
    expect(infoTypes(rig).filter((type) => type === "activeAssetData")).toHaveLength(1)
  })

  test("a spot order is 1, and a builder dex's perp is read by its own name", async () => {
    const rig = await grantedRig(null)
    rig.fake.testnet.account(OWNER).setLeverage("xyz:GOLD", { type: "cross", value: 3 })
    expect(await measureCall(rig, { coin: "@107", price: "1.4", size: "10" })).toMatchObject({ leverage: 1 })
    expect(await measureCall(rig, { coin: "GOLD", dex: "xyz" })).toMatchObject({ leverage: 3 })
  })
})

describe("exposure, as the venue shows the account", () => {
  const opened = (rig: Awaited<ReturnType<typeof grantedRig>>, input: Record<string, unknown>) =>
    rig.fake.testnet.account(OWNER).addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", ...input } as never)

  test("is the order itself when the account holds nothing", async () => {
    expect(await measureCall(await grantedRig(null))).toMatchObject({ exposure: 101 })
  })

  test("adds the value of the positions on the order's dex, long or short, and none of another dex's", async () => {
    const rig = await grantedRig(null)
    hold(rig, "BTC", "1000")
    hold(rig, "ETH", "500.5", "-2")
    hold(rig, "xyz:GOLD", "7000")
    expect(await measureCall(rig)).toMatchObject({ exposure: 1601 })
    expect(await measureCall(rig, { coin: "xyz:GOLD" })).toMatchObject({ exposure: 7101 })
  })

  test("adds each open order that is not reduce-only at its size times its limit, and a trigger at the higher of the two", async () => {
    const rig = await grantedRig(null)
    opened(rig, { size: "2" })
    opened(rig, { price: "100", size: "1", trigger: { price: "120" } })
    opened(rig, { price: "130", size: "1", trigger: { price: "120" } })
    expect(await measureCall(rig)).toMatchObject({ exposure: 200 + 120 + 130 + 101 })
  })

  test("leaves out a reduce-only order, a spot order of the own dex's list and another dex's orders", async () => {
    const rig = await grantedRig(null)
    opened(rig, { size: "5", reduceOnly: true })
    opened(rig, { coin: "@107", price: "1.5", size: "100" })
    opened(rig, { coin: "xyz:GOLD", size: "9" })
    expect(await measureCall(rig)).toMatchObject({ exposure: 101 })
  })

  test("counts what another client opened as it does what this tool did, and the order itself last", async () => {
    const rig = await grantedRig(null)
    hold(rig, "BTC", "1000")
    opened(rig, { size: "2" })
    expect(await measureCall(rig, { size: "3", price: "101" })).toMatchObject({
      notional: 303,
      exposure: 1000 + 200 + 303,
    })
  })

  test("is rounded up once, after the sum: the fractions of its parts add before the ceiling", async () => {
    const rig = await grantedRig(null)
    hold(rig, "BTC", "0.4")
    opened(rig, { price: "0.3", size: "1" })
    rig.fake.testnet.market.setPrices("BTC", { markPx: "100.2" })
    expect(await measureCall(rig)).toMatchObject({ exposure: 101 })
    rig.fake.testnet.market.setPrices("BTC", { markPx: "100.4" })
    expect(await measureCall(rig, { price: "100.1" })).toMatchObject({ exposure: 102 })
  })

  test("a spot order is measured past any bound, and reads nothing", async () => {
    const rig = await grantedRig(null)
    hold(rig, "BTC", "1000")
    const measure = await measureCall(rig, { coin: "@107", price: "1.4", size: "10" })
    expect(measure.exposure).toBe(Number.MAX_SAFE_INTEGER)
    expect(grantMeasureOf(ORDER_BOUNDS, measure)).toBeDefined()
    expect(infoTypes(rig).filter((type) => MEASURING_READS.includes(type ?? ""))).toEqual([])
  })
})

describe("what a measure costs", () => {
  async function requests(
    changes: Record<string, unknown>,
    setup?: (rig: Awaited<ReturnType<typeof grantedRig>>) => void,
  ) {
    const rig = await grantedRig(null)
    setup?.(rig)
    const before = infoTypes(rig).length
    await measureCall(rig, changes)
    return infoTypes(rig).slice(before).sort()
  }

  test("a perp of the venue's own dex: its listing and the three reads", async () => {
    expect(await requests({})).toEqual([
      "activeAssetData",
      "clearinghouseState",
      "frontendOpenOrders",
      "metaAndAssetCtxs",
    ])
  })

  test("a builder dex's perp: one more to find the dex, and one more for a collateral token other than USDC", async () => {
    expect(await requests({ coin: "xyz:GOLD" })).toHaveLength(5)
    const other = await requests({ coin: "abc:ONE" }, (rig) =>
      rig.fake.testnet
        .addToken({ name: "USDH", index: 360 })
        .addDex({ name: "abc", collateralToken: 360, markets: ["ONE"] }),
    )
    expect(other).toHaveLength(6)
    expect(other).toContain("spotMeta")
  })

  test("a spot order: its listing alone", async () => {
    expect(await requests({ coin: "@107", price: "1.4", size: "10" })).toEqual(["spotMetaAndAssetCtxs"])
  })
})

describe("a measure whose read fails", () => {
  test.each(MEASURING_READS)(
    "%s: is thrown as the read's own error, which leaves the call with no measure",
    async (type) => {
      const rig = await grantedRig(null)
      rig.fake.inject("testnet", type, { json: { unexpected: true } }, { once: true })
      await expect(measureCall(rig)).rejects.toMatchObject({
        code: "upstream_error",
        message: expect.stringContaining("Hyperliquid testnet answered an unexpected"),
      })
      rig.fake.inject("testnet", type, { status: 429 }, { once: true })
      await expect(measureCall(rig)).rejects.toMatchObject({ code: "rate_limited" })
      rig.fake.inject("testnet", type, { status: 500, body: null }, { once: true })
      await expect(measureCall(rig)).rejects.toMatchObject({ code: "upstream_error" })
      expect(await measureCall(rig)).toEqual(BASE_MEASURE)
    },
  )
})
