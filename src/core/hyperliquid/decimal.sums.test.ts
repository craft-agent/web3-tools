import { describe, expect, test } from "bun:test"
import {
  add,
  divideByWhole,
  formatDecimal,
  formatExact,
  halve,
  parseDecimal,
  ratio,
  subtract,
  type Decimal,
} from "./decimal"

function decimal(text: string): Decimal {
  const value = parseDecimal(text)
  if (value === null) throw new Error(`Not a decimal: ${text}`)
  return value
}

describe("add, subtract and halve", () => {
  test("are exact across scales", () => {
    expect(formatExact(add(decimal("0.1"), decimal("0.2")))).toBe("0.3")
    expect(formatExact(add(decimal("123456789012345678.5"), decimal("0.000000001")))).toBe(
      "123456789012345678.500000001",
    )
    expect(formatExact(subtract(decimal("100.3"), decimal("100.25")))).toBe("0.05")
    expect(formatExact(subtract(decimal("1"), decimal("1.5")))).toBe("-0.5")
  })

  test("halving gives the mean of two values with one more digit, never rounded", () => {
    expect(formatExact(halve(add(decimal("100.1"), decimal("100.2"))))).toBe("100.15")
    expect(formatExact(halve(add(decimal("3"), decimal("4"))))).toBe("3.5")
    expect(formatExact(halve(decimal("0")))).toBe("0")
  })
})

describe("ratio", () => {
  test("is a quotient times a factor, rounded half away from zero to the digits asked", () => {
    const bps = (a: string, b: string) => {
      const value = ratio(decimal(a), decimal(b), 10_000n, 2)
      return value === null ? null : formatDecimal(value, 2)
    }

    expect(bps("0.1", "100.15")).toBe("9.99")
    expect(bps("1", "3")).toBe("3333.33")
    expect(bps("2", "3")).toBe("6666.67")
    expect(bps("-2", "3")).toBe("-6666.67")
    expect(bps("0", "5")).toBe("0")
  })

  test("is null for a denominator of 0, where no ratio can be told", () => {
    expect(ratio(decimal("1"), decimal("0.00"), 100n, 2)).toBeNull()
  })
})

describe("divideByWhole", () => {
  test("is the mean of a sum, rounded half away from zero to the digits asked", () => {
    expect(formatDecimal(divideByWhole(decimal("0.0000375"), 3n, 10), 10)).toBe("0.0000125")
    expect(formatDecimal(divideByWhole(decimal("1"), 3n, 2), 2)).toBe("0.33")
    expect(formatDecimal(divideByWhole(decimal("2"), 3n, 2), 2)).toBe("0.67")
    expect(formatDecimal(divideByWhole(decimal("-2"), 3n, 2), 2)).toBe("-0.67")
    expect(formatDecimal(divideByWhole(decimal("-0.001"), 3n, 2), 2)).toBe("0")
  })
})
