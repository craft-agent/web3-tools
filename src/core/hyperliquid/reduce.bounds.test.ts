import { afterEach, describe, expect, test } from "bun:test"
import { measureOf } from "../grant/match"
import { cleanGrantRigs, infoTypes } from "./order.grants.testing"
import { REDUCE_BOUNDS } from "./reduce.bounds"
import { makeReduceRig, reduceArgs, tpslArgs, type ReduceRig } from "./reduce.testing"

afterEach(cleanGrantRigs)

/** The measure of a call, as the grant check takes it. */
function measureCall(rig: ReduceRig, args: Record<string, unknown> = reduceArgs()): Promise<Record<string, unknown>> {
  return rig.tool.measure!(rig.tool.input.parse(args), rig.ctx) as Promise<Record<string, unknown>>
}

const REQUESTS_OF_A_MEASURE_ONLY = ["activeAssetData", "frontendOpenOrders"]

describe("the bounds web3_hyperliquid_reduce publishes", () => {
  test("two, of the kinds a grant can check, and their descriptions hold no URL", () => {
    expect(Object.entries(REDUCE_BOUNDS).map(([name, bound]) => [name, bound.kind])).toEqual([
      ["market", "prefix"],
      ["notional", "max"],
    ])
    for (const bound of Object.values(REDUCE_BOUNDS)) {
      expect(bound.description.length).toBeGreaterThan(40)
      expect(bound.description).not.toMatch(/https?:|\.xyz|api\.hyperliquid|\/exchange|\/info/i)
    }
    expect(REDUCE_BOUNDS.market).toMatchObject({ separator: "/" })
    expect(REDUCE_BOUNDS.market.description).toContain("a reduce may be on")
    expect(REDUCE_BOUNDS.notional.description).toContain("for a take-profit and stop-loss, the higher trigger")
  })

  test("the tool declares them, and a measure in the shape a grant reads", async () => {
    const rig = makeReduceRig()
    expect(rig.tool.bounds).toBe(REDUCE_BOUNDS)
    const measure = await measureCall(rig)
    expect(Object.keys(measure)).toEqual(["market", "notional"])
    expect(measureOf(REDUCE_BOUNDS, measure)).toEqual({ market: "testnet/perp/BTC", notional: 101 })
  })
})

describe("notional, in whole units of the quote token", () => {
  test.each([
    ["a close below the market is measured at the market (100.2)", reduceArgs({ size: "2" }), 201],
    [
      "a close of a short above the market is measured at its own price",
      reduceArgs({ coin: "ETH", side: "buy", size: "3", price: "105" }),
      315,
    ],
    ["a limit reduce far above the market", reduceArgs({ kind: "limit", price: "150" }), 150],
    ["a limit reduce far below it", reduceArgs({ kind: "limit", price: "50", size: "1.5" }), 151],
    ["a take-profit and stop-loss, at the higher trigger", tpslArgs(), 220],
    ["the same on a short", tpslArgs({ coin: "ETH", side: "buy", size: "3", tp: "90", sl: "110" }), 330],
    ["a stop-loss alone below the market, measured at the market", tpslArgs({ tp: undefined, sl: "95" }), 201],
  ])("%s", async (_what, args, notional) => {
    expect(await measureCall(makeReduceRig(), args)).toMatchObject({ notional })
  })

  test("a fraction is rounded up and never down, exact to the last decimal", async () => {
    const rig = makeReduceRig()
    rig.fake.testnet.market.setPrices("BTC", { midPx: "10", markPx: "10" })
    expect(await measureCall(rig, reduceArgs({ kind: "limit", price: "10.01", size: "1" }))).toMatchObject({
      notional: 11,
    })
    expect(await measureCall(rig, reduceArgs({ kind: "limit", price: "10", size: "1.0001" }))).toMatchObject({
      notional: 11,
    })
    expect(await measureCall(rig, reduceArgs({ kind: "limit", price: "10", size: "1" }))).toMatchObject({
      notional: 10,
    })
    rig.fake.testnet.market.setPrices("BTC", { markPx: "10.0000001" })
    expect(await measureCall(rig, reduceArgs({ kind: "limit", price: "10", size: "1" }))).toMatchObject({
      notional: 11,
    })
  })

  test("a builder dex's perp is measured by its own path", async () => {
    expect(await measureCall(makeReduceRig(), reduceArgs({ coin: "xyz:GOLD", size: "1.5" }))).toEqual({
      market: "testnet/dex/xyz/GOLD",
      notional: 151,
    })
  })
})

describe("what a measure costs", () => {
  test("only what the build reads: the listing and the position, and nothing of the leverage or the holdings", async () => {
    const rig = makeReduceRig()
    const before = infoTypes(rig).length
    await measureCall(rig)
    const types = infoTypes(rig).slice(before).sort()
    expect(types).toEqual(["clearinghouseState", "metaAndAssetCtxs"])
    expect(types.filter((type) => REQUESTS_OF_A_MEASURE_ONLY.includes(type ?? ""))).toEqual([])
  })

  test("a position that cannot be read leaves the call with no measure, as the read's own error", async () => {
    const rig = makeReduceRig()
    rig.fake.inject("testnet", "clearinghouseState", { status: 429 }, { once: true })
    await expect(measureCall(rig)).rejects.toMatchObject({ code: "rate_limited" })
    rig.fake.inject("testnet", "clearinghouseState", { json: { unexpected: true } }, { once: true })
    await expect(measureCall(rig)).rejects.toMatchObject({ code: "upstream_error" })
    expect(await measureCall(rig)).toMatchObject({ notional: 101 })
  })

  test("a reduce that does not fit the position has no measure, since the gate refuses it", async () => {
    await expect(measureCall(makeReduceRig(), reduceArgs({ size: "5" }))).rejects.toMatchObject({
      code: "invalid_argument",
    })
  })
})
