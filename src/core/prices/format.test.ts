import { describe, expect, test } from "bun:test"
import { centsText, isoSeconds, percentOf, priceText, totalText, usdCents } from "./format"

describe("priceText", () => {
  test("keeps up to 8 significant digits, in plain notation, with no float noise", () => {
    expect(priceText(1649.73)).toBe("1649.73")
    expect(priceText(0.999746)).toBe("0.999746")
    expect(priceText(0.1 + 0.2)).toBe("0.3")
    expect(priceText(1234.567891234)).toBe("1234.5679")
    expect(priceText(0.0000012345678912)).toBe("0.0000012345679")
    expect(priceText(123456789)).toBe("123456790")
    expect(priceText(1)).toBe("1")
    expect(priceText(100)).toBe("100")
    expect(priceText(0)).toBe("0")
  })

  test("never uses an exponent, however small or large", () => {
    expect(priceText(1e-12)).toBe("0.000000000001")
    expect(priceText(3e22)).toBe("30000000000000000000000")
  })
})

describe("totals, percentages and times", () => {
  test("a total has 2 decimals, a percentage 2 decimals, a time is to the second in UTC", () => {
    expect(totalText(201761088976.6627)).toBe("201761088976.66")
    expect(totalText(0)).toBe("0.00")
    expect(totalText(2e21)).toBe("2000000000000000000000.00")
    expect(percentOf(-0.23734611697524916)).toBe(-0.24)
    expect(isoSeconds(1_700_000_000)).toBe("2023-11-14T22:13:20Z")
    expect(isoSeconds("soon")).toBeNull()
    expect(isoSeconds(Number.NaN)).toBeNull()
  })

  test("a value in cents is exact and rounds half up", () => {
    expect(usdCents(10n ** 18n, 18, "1649.73")).toBe(164_973n)
    expect(usdCents(1_500_000n, 6, "0.999746")).toBe(150n)
    expect(usdCents(4n, 3, "1")).toBe(0n)
    expect(usdCents(5n, 3, "1")).toBe(1n)
    expect(usdCents(5n, 2, "1")).toBe(5n)
    expect(centsText(164_973n)).toBe("1649.73")
    expect(centsText(5n)).toBe("0.05")
    expect(centsText(0n)).toBe("0.00")
  })
})
