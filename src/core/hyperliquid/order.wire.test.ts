import { afterEach, describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { cleanOrderRigs, makeOrderRig, orderArgs, type OrderRig } from "./order.testing"

afterEach(cleanOrderRigs)

type Wire = { type: string; orders: Record<string, unknown>[]; grouping: string }

/** The action a call signs, as its description pins it (the wire the venue hashes, without client order ids). */
async function wireOf(rig: OrderRig, changes: Record<string, unknown>): Promise<Wire> {
  const description = await wholeCallDescription(rig.tool, orderArgs(changes), rig.ctx)
  if (!description?.pins) throw new Error("the call has no description")
  return JSON.parse(description.pins.action as string) as Wire
}

const limit = (tif: string) => ({ limit: { tif } })
const trigger = (px: string, tpsl: string) => ({ trigger: { isMarket: true, triggerPx: px, tpsl } })

describe("the order that is signed", () => {
  test.each([
    ["no tif, which is gtc", {}, "Gtc"],
    ["gtc", { tif: "gtc" }, "Gtc"],
    ["alo", { tif: "alo", price: "99" }, "Alo"],
    ["ioc", { tif: "ioc" }, "Ioc"],
  ])(
    "a limit order with %s is a %s limit order at its price, not reduce-only, with no leg",
    async (_what, changes, tif) => {
      const wire = await wireOf(makeOrderRig(), changes)
      expect(wire).toEqual({
        type: "order",
        orders: [{ a: 0, b: true, p: (changes as { price?: string }).price ?? "100", s: "1", r: false, t: limit(tif) }],
        grouping: "na",
      })
    },
  )

  test("a market order is an immediate-or-cancel limit order at the price given, buy or sell", async () => {
    const rig = makeOrderRig()
    expect((await wireOf(rig, { type: "market", price: "101" })).orders).toEqual([
      { a: 0, b: true, p: "101", s: "1", r: false, t: limit("Ioc") },
    ])
    expect((await wireOf(rig, { type: "market", side: "sell", price: "99" })).orders).toEqual([
      { a: 0, b: false, p: "99", s: "1", r: false, t: limit("Ioc") },
    ])
  })

  test("a perp of the own dex, a builder dex's perp and a spot pair each have their asset id", async () => {
    const rig = makeOrderRig()
    const asset = async (changes: Record<string, unknown>) => (await wireOf(rig, changes)).orders[0]?.a
    expect(await asset({ coin: "BTC" })).toBe(0)
    expect(await asset({ coin: "ETH" })).toBe(1)
    expect(await asset({ coin: "xyz:GOLD" })).toBe(110000)
    expect(await asset({ coin: "GOLD", dex: "xyz" })).toBe(110000)
    expect(await asset({ coin: "PURR/USDC", price: "1.4", size: "10" })).toBe(10107)
    expect(await asset({ coin: "@107", price: "1.4", size: "10" })).toBe(10107)
  })

  test("figures are signed in their plain form, without trailing zeros", async () => {
    const [order] = (await wireOf(makeOrderRig(), { size: "1.5000", price: "100.50" })).orders
    expect(order).toMatchObject({ s: "1.5", p: "100.5" })
  })
})

describe("the legs of an order", () => {
  test("a buy with both legs: the order, then a take-profit and a stop-loss that sell, grouped normalTpsl", async () => {
    expect(await wireOf(makeOrderRig(), { tp: "110", sl: "90" })).toEqual({
      type: "order",
      orders: [
        { a: 0, b: true, p: "100", s: "1", r: false, t: limit("Gtc") },
        { a: 0, b: false, p: "99", s: "1", r: true, t: trigger("110", "tp") },
        { a: 0, b: false, p: "81", s: "1", r: true, t: trigger("90", "sl") },
      ],
      grouping: "normalTpsl",
    })
  })

  test("a sell's legs buy, a tenth above their trigger", async () => {
    const wire = await wireOf(makeOrderRig(), { side: "sell", price: "100", tp: "90", sl: "110" })
    expect(wire.orders.slice(1)).toEqual([
      { a: 0, b: true, p: "99", s: "1", r: true, t: trigger("90", "tp") },
      { a: 0, b: true, p: "121", s: "1", r: true, t: trigger("110", "sl") },
    ])
    expect(wire.orders[0]).toMatchObject({ b: false, r: false })
  })

  test("one leg is one leg, in its own place: the stop-loss alone follows the order, and the legs take the order's size", async () => {
    const wire = await wireOf(makeOrderRig(), { sl: "90", size: "2.5" })
    expect(wire.orders).toHaveLength(2)
    expect(wire.orders[1]).toMatchObject({ s: "2.5", r: true, t: trigger("90", "sl") })
    expect(wire.grouping).toBe("normalTpsl")
  })

  test("a market order's legs are signed as a limit order's are", async () => {
    const wire = await wireOf(makeOrderRig(), { type: "market", price: "101", tp: "110" })
    expect(wire.orders.map((order) => order.p)).toEqual(["101", "99"])
  })

  test.each([
    [
      "a buy's take-profit whose tenth is off the step moves up onto it, towards the trigger",
      { tp: "123.45" },
      "111.11",
    ],
    [
      "a buy's stop-loss whose tenth is off the step moves up onto it, even to a rounder price",
      { tp: "200", sl: "99.99" },
      "90",
    ],
    [
      "a sell's take-profit whose tenth is off the step moves down onto it",
      { side: "sell", price: "200", tp: "123.45" },
      "135.79",
    ],
    [
      "a sell's stop-loss across a power of ten stays within a tenth",
      { side: "sell", price: "1", size: "10", sl: "9.1" },
      "10.01",
    ],
  ])("%s", async (_what, changes, price) => {
    const wire = await wireOf(makeOrderRig(), changes)
    expect(wire.orders.at(-1)?.p).toBe(price)
  })

  test("a market with no size decimals has six price decimals, which a small leg price keeps", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.setOwnMarkets([{ name: "BTC", szDecimals: 0 }])
    const wire = await wireOf(rig, { size: "1000000", price: "0.00002", tp: "0.000123" })
    expect(wire.orders[1]).toMatchObject({ p: "0.000111", t: trigger("0.000123", "tp") })
  })

  test("the leg's price is the same however the market's prices stand, since it comes from the trigger alone", async () => {
    const rig = makeOrderRig()
    const before = await wireOf(rig, { tp: "110" })
    rig.fake.testnet.market.setPrices("BTC", { midPx: "70", markPx: "71" })
    expect(await wireOf(rig, { tp: "110" })).toEqual(before)
  })
})
