import { describe, expect, test } from "bun:test"
import {
  absolute,
  ceilWhole,
  compareDecimals,
  formatDecimal,
  multiply,
  parseDecimal,
  percentChange,
  times,
  type Decimal,
} from "./decimal"

function decimal(text: string): Decimal {
  const value = parseDecimal(text)
  if (value === null) throw new Error(`Not a decimal: ${text}`)
  return value
}

function change(now: string, prev: string, digits = 2): string | null {
  const value = percentChange(decimal(now), decimal(prev), digits)
  return value === null ? null : formatDecimal(value, digits)
}

describe("parseDecimal", () => {
  test("reads a sign, digits and a fraction exactly", () => {
    expect(parseDecimal("12.50")).toEqual({ units: 1250n, scale: 2 })
    expect(parseDecimal("-0.0001")).toEqual({ units: -1n, scale: 4 })
    expect(parseDecimal("+7")).toEqual({ units: 7n, scale: 0 })
    expect(parseDecimal("0")).toEqual({ units: 0n, scale: 0 })
    expect(parseDecimal("00012.5")).toEqual({ units: 125n, scale: 1 })
  })

  test("keeps every digit of a figure no float could hold", () => {
    expect(formatDecimal(decimal("123456789012345678.123456789"), 9)).toBe("123456789012345678.123456789")
  })

  test.each(["", ".", ".5", "5.", "1e5", "1,5", " 1", "1 ", "--1", "+-1", "NaN", "Infinity", "0x10", "1.2.3", "a"])(
    "refuses %p",
    (text) => {
      expect(parseDecimal(text)).toBeNull()
    },
  )

  test("refuses a text longer than any figure", () => {
    expect(parseDecimal("1".repeat(81))).toBeNull()
    expect(parseDecimal("1".repeat(80))).not.toBeNull()
  })
})

describe("multiply and times", () => {
  test("a product is exact", () => {
    expect(formatDecimal(multiply(decimal("0.1"), decimal("0.2")), 2)).toBe("0.02")
    expect(formatDecimal(multiply(decimal("1000.5"), decimal("50000.25")), 6)).toBe("50025250.125")
    expect(formatDecimal(multiply(decimal("-2"), decimal("0.5")), 2)).toBe("-1")
  })

  test("a rate times a whole number keeps the rate's digits", () => {
    expect(formatDecimal(times(decimal("0.0000125"), 876_000n), 2)).toBe("10.95")
    expect(formatDecimal(times(decimal("-0.00005"), 876_000n), 2)).toBe("-43.8")
    expect(times(decimal("0"), 5n).units).toBe(0n)
  })
})

describe("percentChange", () => {
  test("is (now - prev) / prev x 100", () => {
    expect(change("110", "100")).toBe("10")
    expect(change("50000", "49000")).toBe("2.04")
    expect(change("0.5", "2")).toBe("-75")
  })

  test("is negative when the price fell", () => {
    expect(change("2500", "2600")).toBe("-3.85")
    expect(change("1", "3")).toBe("-66.67")
  })

  test("is 0 when nothing moved, and has no sign on a rounded zero", () => {
    expect(change("100", "100")).toBe("0")
    expect(change("99999.99", "100000")).toBe("0")
    expect(change("100000.001", "100000")).toBe("0")
  })

  test("is null where the base is zero, however it is written", () => {
    for (const prev of ["0", "0.0", "-0", "0.000"]) expect(change("5", prev)).toBeNull()
    expect(change("0", "0")).toBeNull()
  })

  test("rounds half away from zero, on either side of zero", () => {
    expect(change("100.005", "100", 2)).toBe("0.01")
    expect(change("99.995", "100", 2)).toBe("-0.01")
    expect(change("100.0049", "100", 2)).toBe("0")
    expect(change("1.125", "1", 1)).toBe("12.5")
  })

  test("is exact for operands of different scales and for a negative base", () => {
    expect(change("0.000003", "0.000002")).toBe("50")
    expect(change("1", "-2")).toBe("-150")
  })
})

describe("formatDecimal", () => {
  test("rounds half away from zero to the named digits and trims trailing zeros", () => {
    expect(formatDecimal(decimal("1.005"), 2)).toBe("1.01")
    expect(formatDecimal(decimal("-1.005"), 2)).toBe("-1.01")
    expect(formatDecimal(decimal("1.004"), 2)).toBe("1")
    expect(formatDecimal(decimal("2.50"), 2)).toBe("2.5")
    expect(formatDecimal(decimal("2.5"), 0)).toBe("3")
    expect(formatDecimal(decimal("-2.5"), 0)).toBe("-3")
    expect(formatDecimal(decimal("2.4"), 0)).toBe("2")
  })

  test("never gives an exponent, a sign on zero or a point without digits", () => {
    expect(formatDecimal(decimal("0.0000000001"), 2)).toBe("0")
    expect(formatDecimal(decimal("-0.001"), 2)).toBe("0")
    expect(formatDecimal(decimal("100000000000000000000"), 2)).toBe("100000000000000000000")
    expect(formatDecimal(decimal("0.00000001"), 8)).toBe("0.00000001")
    expect(formatDecimal(decimal("12"), 4)).toBe("12")
  })
})

describe("absolute and compareDecimals", () => {
  test("absolute drops the sign", () => {
    expect(absolute(decimal("-1.50"))).toEqual({ units: 150n, scale: 2 })
    expect(absolute(decimal("1.5"))).toEqual({ units: 15n, scale: 1 })
  })

  test("comparison is exact across scales", () => {
    expect(compareDecimals(decimal("1.10"), decimal("1.1"))).toBe(0)
    expect(compareDecimals(decimal("0.1"), decimal("0.10000000000000001"))).toBeLessThan(0)
    expect(compareDecimals(decimal("2"), decimal("-3"))).toBeGreaterThan(0)
  })
})

describe("ceilWhole", () => {
  test("rounds up to the next whole number and keeps a whole one", () => {
    expect(ceilWhole(decimal("9.01"))).toBe(10n)
    expect(ceilWhole(decimal("9.0000000001"))).toBe(10n)
    expect(ceilWhole(decimal("9.00"))).toBe(9n)
    expect(ceilWhole(decimal("0.00000001"))).toBe(1n)
    expect(ceilWhole(decimal("0"))).toBe(0n)
    expect(ceilWhole(decimal("123456789012345678.5"))).toBe(123456789012345679n)
  })
})
