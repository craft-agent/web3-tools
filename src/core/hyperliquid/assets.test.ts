import { describe, expect, test } from "bun:test"
import { isToolError } from "../errors"
import { perpAssetId, spotAssetId } from "./assets"

/** The code a call failed with, or `none` when it did not fail. */
function failureOf(call: () => unknown): string {
  try {
    call()
  } catch (error) {
    return isToolError(error) ? error.code : "not a ToolError"
  }
  return "none"
}

describe("perpAssetId", () => {
  test("a perp of the venue's own dex is its index", () => {
    expect(perpAssetId(0, 0)).toBe(0)
    expect(perpAssetId(0, 3)).toBe(3)
  })

  test("a perp of a builder dex is 100000 + dex index × 10000 + index", () => {
    expect(perpAssetId(1, 0)).toBe(110_000)
    expect(perpAssetId(1, 7)).toBe(110_007)
    expect(perpAssetId(3, 12)).toBe(130_012)
    expect(perpAssetId(1, 9999)).toBe(119_999)
  })

  test("a negative or fractional input is an internal error, and so is an index past the dex's block", () => {
    const refused: [number, number][] = [
      [-1, 0],
      [1, -1],
      [1.5, 0],
      [1, 0.5],
      [Number.NaN, 0],
      [1, Number.POSITIVE_INFINITY],
      [1, 10_000],
      [0, 10_000],
    ]
    for (const [dexIndex, index] of refused) {
      expect(failureOf(() => perpAssetId(dexIndex, index))).toBe("internal_error")
    }
  })
})

describe("spotAssetId", () => {
  test("is 10000 + the pair's index", () => {
    expect(spotAssetId(0)).toBe(10_000)
    expect(spotAssetId(107)).toBe(10_107)
  })

  test("refuses a negative or fractional index as an internal error", () => {
    for (const index of [-1, 0.5, Number.NaN]) {
      expect(failureOf(() => spotAssetId(index))).toBe("internal_error")
    }
  })
})
