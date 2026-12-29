import { afterEach, describe, expect, test } from "bun:test"
import { checkPin } from "../../entry/pin"
import { ToolError } from "../errors"
import { cleanOrderRigs, makeOrderRig, orderArgs, type OrderRig } from "./order.testing"

afterEach(cleanOrderRigs)

const market = (changes: Record<string, unknown>) => orderArgs({ type: "market", price: "101", ...changes })

/** Changes the venue at the third read of BTC's listing: the gate reads it, `execute` reads it, and the lock reads it again. */
function moveUnderTheLock(rig: OrderRig, change: () => void): void {
  rig.beforeInfo = (type, count) => {
    if (type === "metaAndAssetCtxs" && count === 3) change()
  }
}

describe("a market order's worst price against the mid (100.25)", () => {
  test.each([
    ["a buy's from the mid", { price: "100.25" }],
    ["a buy's up to 5% above it", { price: "105.26" }],
    ["a sell's at the mid", { side: "sell", price: "100.25" }],
    ["a sell's down to 5% below it", { side: "sell", price: "95.24" }],
  ])("%s is taken", async (_what, changes) => {
    const rig = makeOrderRig()
    const result = await rig.run(market(changes))
    expect(result.orders[0]?.status).toBe("filled")
    expect(rig.posts()).toHaveLength(1)
  })

  test.each([
    [
      "a buy's below the mid",
      { price: "100.24" },
      "A buy's worst price 100.24 is below the mid 100.25, where it could not fill; give a `price` from the mid up to 105.2625.",
    ],
    [
      "a buy's more than 5% above it",
      { price: "105.27" },
      "A buy's worst price 105.27 is more than 5% above the mid 100.25; give a `price` from the mid up to 105.2625.",
    ],
    [
      "a sell's above the mid",
      { side: "sell", price: "100.26" },
      "A sell's worst price 100.26 is above the mid 100.25, where it could not fill; give a `price` from 95.2375 up to the mid.",
    ],
    [
      "a sell's more than 5% below it",
      { side: "sell", price: "95.23" },
      "A sell's worst price 95.23 is more than 5% below the mid 100.25; give a `price` from 95.2375 up to the mid.",
    ],
  ])("%s is refused naming the bound, and nothing is rounded or posted", async (_what, changes, message) => {
    const rig = makeOrderRig()
    const error = await rig.invoke(market(changes)).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: "invalid_argument", message })
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("a market with no mid cannot be checked, so no market order is placed on it", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.market.setPrices("BTC", { midPx: null })
    const message = "BTC has no mid price on Hyperliquid testnet now, so a market order's worst price cannot be checked"
    await expect(rig.invoke(market({}))).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining(message),
    })
    expect(rig.posts()).toEqual([])
  })

  test("a limit order is not held to the band: it rests or takes the book wherever its price is", async () => {
    const rig = makeOrderRig()
    expect((await rig.invoke(orderArgs({ price: "50" }))).orders[0]?.status).toBe("resting")
    expect((await rig.invoke(orderArgs({ price: "500" }))).orders[0]?.status).toBe("filled")
  })
})

describe("the legs of a market order against the mark price (100.2)", () => {
  test.each([
    ["a buy's take-profit at the mark", { tp: "100.2" }, "A buy's `tp` must be above the mark price (100.2)"],
    ["a buy's stop-loss at the mark", { sl: "100.2" }, "A buy's `sl` must be below the mark price (100.2)"],
    [
      "a sell's take-profit at the mark",
      { side: "sell", price: "99", tp: "100.2" },
      "A sell's `tp` must be below the mark price (100.2)",
    ],
    [
      "a sell's stop-loss at the mark",
      { side: "sell", price: "99", sl: "100.2" },
      "A sell's `sl` must be above the mark price (100.2)",
    ],
  ])("%s would trigger at once, and is refused", async (_what, changes, message) => {
    const rig = makeOrderRig()
    await expect(rig.invoke(market(changes))).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining(message),
    })
    expect(rig.posts()).toEqual([])
  })

  test("a leg between the mark and the limit price is fine for a market order, and the mid is no reference", async () => {
    const rig = makeOrderRig()
    const result = await rig.invoke(market({ tp: "100.3", sl: "100.1" }))
    expect(result.orders.map((order) => order.leg)).toEqual(["order", "tp", "sl"])
  })
})

describe("what moves between the prompt and the run", () => {
  test("a mid that left the band after the prompt fails the pin, and the run refuses it as it would a new call", async () => {
    const rig = makeOrderRig()
    const approval = await rig.approve(market({}))
    expect(approval.pin).toBeDefined()
    rig.fake.testnet.market.setPrices("BTC", { midPx: "80" })
    await expect(checkPin(rig.tool, market({}), rig.ctx, approval.pin)).rejects.toBeInstanceOf(ToolError)
    await expect(rig.invoke(market({}))).rejects.toMatchObject({ code: "invalid_argument" })
    expect(rig.posts()).toEqual([])
  })

  test("a mid that moves within the band changes nothing the prompt showed, and the order posts", async () => {
    const rig = makeOrderRig()
    const approval = await rig.approve(market({}))
    rig.fake.testnet.market.setPrices("BTC", { midPx: "100.5" })
    await checkPin(rig.tool, market({}), rig.ctx, approval.pin)
    expect((await rig.invoke(market({}))).orders[0]).toMatchObject({ status: "filled", average_price: "100.5" })
  })
})

describe("what moves under the ledger's lock is stale, and nothing is signed, recorded or posted", () => {
  test.each([
    ["the mid leaves the band", () => ({ midPx: "80" }), {}],
    ["the mid goes", () => ({ midPx: null }), {}],
    ["the mark passes a leg's trigger", () => ({ markPx: "120" }), { tp: "110" }],
  ])("%s", async (_what, prices, changes) => {
    const rig = makeOrderRig()
    moveUnderTheLock(rig, () => rig.fake.testnet.market.setPrices("BTC", prices()))
    const error = await rig.invoke(market(changes)).catch((caught: unknown) => caught)
    expect(error).toMatchObject({
      code: "stale",
      message: expect.stringContaining("What the call was checked against changed"),
    })
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("a market that is delisted, or gone, or listed at another place is stale too", async () => {
    for (const markets of [[{ name: "BTC", delisted: true }], ["ETH"], ["ETH", "BTC"]] as const) {
      const rig = makeOrderRig()
      moveUnderTheLock(rig, () => rig.fake.testnet.setOwnMarkets(markets))
      await expect(rig.invoke(orderArgs())).rejects.toMatchObject({ code: "stale" })
      expect(rig.posts()).toEqual([])
      expect(await rig.rows()).toEqual([])
    }
  })

  test("a limit order has no price to move: it posts however the mid moves under the lock", async () => {
    const rig = makeOrderRig()
    moveUnderTheLock(rig, () => rig.fake.testnet.market.setPrices("BTC", { midPx: "80", markPx: "80" }))
    expect((await rig.invoke(orderArgs({ tp: "110", sl: "90" }))).orders).toHaveLength(3)
  })
})
