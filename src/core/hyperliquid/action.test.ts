import { describe, expect, test } from "bun:test"
import { prepareVenueAction } from "./action.prepare"
import type { VenueActionRequest, WireAction } from "./action"
import {
  ADDRESS,
  asset,
  cancel,
  CLOID,
  expectInvalid,
  l1,
  leg,
  NONCE,
  order,
  send,
  user,
  wireOf,
} from "./action.fixtures"

describe("the request", () => {
  test.each([
    ["a network that is not in the table", { network: "devnet" }],
    ["no network", { network: undefined }],
    ["a nonce of 0", { nonce: 0 }],
    ["a negative nonce", { nonce: -1 }],
    ["a nonce that is a float", { nonce: 1.5 }],
    ["a nonce that is unsafe", { nonce: 2 ** 53 }],
    ["a nonce that is a string", { nonce: "1" }],
  ])("refuses %s", (_name, change) => {
    expectInvalid({ ...(cancel() as object), ...change })
  })

  test.each([
    ["no expiry", undefined],
    ["an expiry equal to the nonce", NONCE],
    ["an expiry before the nonce", NONCE - 1],
    ["an expiry that is a float", NONCE + 0.5],
    ["an expiry that is unsafe", 2 ** 53],
    ["an expiry that is a string", "soon"],
    ["an expiry that is null", null],
  ])("refuses an L1 action with %s", (_name, expiresAfter) => {
    expectInvalid({ ...(cancel() as object), expiresAfter })
  })

  test("takes an L1 action whose expiry is a millisecond after its nonce", () => {
    const prepared = prepareVenueAction({ ...(cancel() as VenueActionRequest), expiresAfter: NONCE + 1 })
    expect(prepared.expiresAfter).toBe(NONCE + 1)
  })

  test("refuses a user-signed action with an expiry, whatever it is", () => {
    for (const expiresAfter of [NONCE + 60_000, NONCE, 0, null]) {
      expectInvalid({ ...(send() as object), expiresAfter })
      expectInvalid({ ...(asset() as object), expiresAfter })
    }
  })

  test("refuses no action, and a kind that is not one of ours", () => {
    expectInvalid(l1(undefined))
    expectInvalid(l1(null))
    expectInvalid(l1({ type: "withdraw3", destination: ADDRESS, amount: "1" }))
    expectInvalid(user({ type: "approveAgent", agentAddress: ADDRESS }))
    expectInvalid(user({ type: "toString" }))
  })

  test("builds the wire from the fields it knows, so no other key of an action reaches it", () => {
    const wire = wireOf(l1({ type: "order", orders: [leg()], grouping: "na", vaultAddress: ADDRESS, data: "0x00" }))
    expect(Object.keys(wire)).toEqual(["type", "orders", "grouping"])
  })
})

describe("a number on the wire", () => {
  const price = (text: unknown): string => (wireOf(order({ price: text })).orders as WireAction[])[0].p as string

  test.each([
    ["1670.10", "1670.1"],
    ["83447.0", "83447"],
    ["100", "100"],
    ["0.5", "0.5"],
    ["0.12345678", "0.12345678"],
    ["1.100000000", "1.1"],
    ["0.1000000000", "0.1"],
    ["007", "7"],
    ["00.50", "0.5"],
    ["0.00000001", "0.00000001"],
    ["12345678901234567890.5", "12345678901234567890.5"],
  ])("%s is written %s", (text, written) => {
    expect(price(text)).toBe(written)
  })

  test.each([
    ["an empty string", ""],
    ["a word", "abc"],
    ["a sign", "+1"],
    ["a minus", "-1"],
    ["an exponent", "1e3"],
    ["a missing whole part", ".5"],
    ["a bare point", "5."],
    ["spaces", " 1"],
    ["a comma", "1,5"],
    ["zero", "0"],
    ["zeros", "0.000"],
    ["more than 8 decimals", "0.123456789"],
    ["more than 8 decimals after a whole part", "1.000000001"],
    ["a number, not a string", 1],
    ["a bigint", 1n],
    ["no value", undefined],
  ])("refuses %s", (_name, text) => {
    expectInvalid(order({ price: text }))
    expectInvalid(order({ size: text }))
    expectInvalid(order({ type: { trigger: { price: text, kind: "tp" } } }))
    expectInvalid(send({ amount: text }))
  })
})

describe("an order", () => {
  test("is built with its keys in the venue's order, and no cloid key without a cloid", () => {
    const [wire] = wireOf(order()).orders as WireAction[]
    expect(Object.keys(wire)).toEqual(["a", "b", "p", "s", "r", "t"])
    const [withCloid] = wireOf(order({ cloid: CLOID })).orders as WireAction[]
    expect(Object.keys(withCloid)).toEqual(["a", "b", "p", "s", "r", "t", "c"])
    expect(withCloid.c).toBe(CLOID)
  })

  test("a trigger fills at the market, and a limit holds its time in force", () => {
    const [trigger] = wireOf(order({ type: { trigger: { price: "70000.0", kind: "sl" } } })).orders as WireAction[]
    expect(trigger.t).toEqual({ trigger: { isMarket: true, triggerPx: "70000", tpsl: "sl" } })
    expect(JSON.stringify(trigger.t)).toBe('{"trigger":{"isMarket":true,"triggerPx":"70000","tpsl":"sl"}}')
    const [limit] = wireOf(order({ type: { limit: "Alo" } })).orders as WireAction[]
    expect(limit.t).toEqual({ limit: { tif: "Alo" } })
  })

  test.each([
    ["an asset below 0", { asset: -1 }],
    ["an asset of 2^32", { asset: 2 ** 32 }],
    ["an asset that is a float", { asset: 1.5 }],
    ["an asset that is a string", { asset: "4" }],
    ["a side that is a string", { isBuy: "true" }],
    ["a reduce-only flag that is a number", { reduceOnly: 0 }],
    ["a time in force that is not offered", { type: { limit: "FrontendMarket" } }],
    ["a trigger kind that is not offered", { type: { trigger: { price: "1", kind: "ts" } } }],
    ["a type that is neither a limit nor a trigger", { type: {} }],
    ["a cloid in upper case", { cloid: CLOID.toUpperCase().replace("0X", "0x") }],
    ["a cloid of 31 bytes", { cloid: CLOID.slice(0, -2) }],
    ["a cloid with no 0x", { cloid: CLOID.slice(2) }],
    ["a cloid that is not hex", { cloid: `0x${"g".repeat(32)}` }],
  ])("refuses %s", (_name, change) => {
    expectInvalid(order(change))
  })

  test("takes 1 to 3 orders, in a grouping the venue has", () => {
    const orders = (count: number, grouping = "na"): unknown =>
      l1({ type: "order", orders: Array.from({ length: count }, () => leg()), grouping })
    expect((wireOf(orders(1)).orders as unknown[]).length).toBe(1)
    expect((wireOf(orders(3, "normalTpsl")).orders as unknown[]).length).toBe(3)
    expect(wireOf(orders(2, "positionTpsl")).grouping).toBe("positionTpsl")
    for (const bad of [orders(0), orders(4), orders(1, "batch")]) expectInvalid(bad)
  })

  test("asset 0 and 2^32 - 1 are the ends of the range", () => {
    expect((wireOf(order({ asset: 0 })).orders as WireAction[])[0].a).toBe(0)
    expect((wireOf(order({ asset: 2 ** 32 - 1 })).orders as WireAction[])[0].a).toBe(2 ** 32 - 1)
  })
})

describe("cancels, modifies, leverage and margin", () => {
  test.each([
    ["an order id of 0", { oid: 0 }],
    ["a negative order id", { oid: -1 }],
    ["an order id that is a float", { oid: 1.5 }],
    ["an order id that is unsafe", { oid: 2 ** 53 }],
    ["an order id that is a string", { oid: "7" }],
    ["an asset that is out of range", { asset: 2 ** 32 }],
  ])("refuses a cancel with %s", (_name, change) => {
    expectInvalid(cancel(change))
  })

  test("takes 1 to 10 cancels, by id or by client order id", () => {
    const many = (type: string, count: number, entry: object): unknown =>
      l1({ type, cancels: Array.from({ length: count }, () => entry) })
    expect((wireOf(many("cancel", 10, { asset: 4, oid: 7 })).cancels as unknown[]).length).toBe(10)
    expect(wireOf(many("cancelByCloid", 1, { asset: 4, cloid: CLOID })).cancels).toEqual([{ asset: 4, cloid: CLOID }])
    expectInvalid(many("cancel", 0, { asset: 4, oid: 7 }))
    expectInvalid(many("cancel", 11, { asset: 4, oid: 7 }))
    expectInvalid(many("cancelByCloid", 11, { asset: 4, cloid: CLOID }))
    expectInvalid(many("cancelByCloid", 1, { asset: 4, cloid: CLOID.toUpperCase() }))
  })

  test("modifies exactly one order, named by id or by client order id", () => {
    const modify = (modifies: unknown): unknown => l1({ type: "batchModify", modifies })
    const one = { oid: 7, order: leg() }
    expect((wireOf(modify([one])).modifies as WireAction[])[0].oid).toBe(7)
    expect((wireOf(modify([{ ...one, oid: CLOID }])).modifies as WireAction[])[0].oid).toBe(CLOID)
    expectInvalid(modify([]))
    expectInvalid(modify([one, one]))
    expectInvalid(modify([{ ...one, oid: 0 }]))
    expectInvalid(modify([{ ...one, oid: "0xABC" }]))
    expectInvalid(modify([{ ...one, order: leg({ price: "0" }) }]))
  })

  test("leverage is a whole number from 1, and margin a nonzero whole number", () => {
    const leverage = (value: unknown): unknown =>
      l1({ type: "updateLeverage", asset: 4, isCross: true, leverage: value })
    const margin = (ntli: unknown): unknown => l1({ type: "updateIsolatedMargin", asset: 4, ntli })
    expect(wireOf(leverage(1)).leverage).toBe(1)
    expect(wireOf(margin(-1)).ntli).toBe(-1)
    expect(wireOf(margin(1)).isBuy).toBe(true)
    for (const bad of [0, -1, 1.5, "5", 2 ** 53]) expectInvalid(leverage(bad))
    for (const bad of [0, 1.5, "5", 2 ** 53, Number.NaN]) expectInvalid(margin(bad))
    expectInvalid(l1({ type: "updateLeverage", asset: 4, isCross: "yes", leverage: 3 }))
  })
})
