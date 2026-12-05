import { describe, expect, test } from "bun:test"
import { effectOf } from "./effect"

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
})
