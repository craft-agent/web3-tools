import { describe, expect, test } from "bun:test"
import { effectOf } from "./effect"

const ORDER = { type: "order" } as const

const orders = (...legs: [asset: number, reduceOnly: boolean][]) => ({
  ...ORDER,
  orders: legs.map(([asset, reduceOnly]) => ({ asset, reduceOnly })),
})

describe("effectOf", () => {
  test("a cancel, by id or by client id, only reduces", () => {
    expect(effectOf({ type: "cancel" })).toBe("reduce")
    expect(effectOf({ type: "cancelByCloid" })).toBe("reduce")
  })

  test("every other kind of action, and one it does not know, increases", () => {
    for (const type of ["order", "batchModify", "updateLeverage", "updateIsolatedMargin", "usdSend", "twapOrder"]) {
      expect(effectOf({ type } as never)).toBe("increase")
    }
  })

  test("an order action reduces only when every order is reduce-only on a perp", () => {
    expect(effectOf(orders([0, true]))).toBe("reduce")
    expect(effectOf(orders([110_000, true], [110_000, true]))).toBe("reduce")
    expect(effectOf(orders([9_999, true]))).toBe("reduce")
  })

  test("an order that is not reduce-only, in any place of the action, increases", () => {
    expect(effectOf(orders([0, false]))).toBe("increase")
    expect(effectOf(orders([0, false], [0, true], [0, true]))).toBe("increase")
    expect(effectOf(orders([0, true], [0, false]))).toBe("increase")
  })

  test("a modify reduces only when its new order is reduce-only on a perp", () => {
    const modify = (asset: number, reduceOnly: boolean) => ({
      type: "batchModify" as const,
      modifies: [{ order: { asset, reduceOnly } }],
    })
    expect(effectOf(modify(0, true))).toBe("reduce")
    expect(effectOf(modify(110_000, true))).toBe("reduce")
    expect(effectOf(modify(0, false))).toBe("increase")
    expect(effectOf(modify(10_107, true))).toBe("increase")
    expect(effectOf({ type: "batchModify", modifies: [] })).toBe("increase")
  })

  test("a spot order increases even when it is reduce-only, and so does an action with no orders to read", () => {
    expect(effectOf(orders([10_107, true]))).toBe("increase")
    expect(effectOf(orders([10_000, true]))).toBe("increase")
    expect(effectOf(orders([99_999, true]))).toBe("increase")
    expect(effectOf(orders())).toBe("increase")
  })
})
