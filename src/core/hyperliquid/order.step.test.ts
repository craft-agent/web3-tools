import { describe, expect, test } from "bun:test"
import { formatAmount } from "../amount"
import { compareDecimals, formatExact, parseDecimal, type Decimal } from "./decimal"
import { priceNeighbours, sizeNeighbours, snapToPriceStep, trimDecimal, type StepNeighbours } from "./order.step"

function decimal(text: string): Decimal {
  const value = parseDecimal(text)
  if (value === null) throw new Error(`Not a decimal: ${text}`)
  return value
}

function shown(neighbours: StepNeighbours | null): [string | null, string] | null {
  return neighbours && [neighbours.below && formatExact(neighbours.below), formatExact(neighbours.above)]
}

/** The rule as the venue states it, worked out from the digits of the text and not from the code under test. */
function isValidPrice(text: string, maxDecimals: number): boolean {
  const [whole = "", rawFraction = ""] = text.split(".")
  const fraction = rawFraction.replace(/0+$/, "")
  if (fraction === "") return true
  const figures = `${whole}${fraction}`.replace(/^0+/, "").length
  return fraction.length <= maxDecimals && figures <= 5
}

/** The nearest valid prices found by walking the multiples of 10^-`maxDecimals` away from `text`; valid prices are all such multiples. */
function walked(text: string, maxDecimals: number): [string | null, string] {
  const { units, scale } = decimal(text)
  const floor =
    scale > maxDecimals ? units / 10n ** BigInt(scale - maxDecimals) : units * 10n ** BigInt(maxDecimals - scale)
  const valid = (steps: bigint) => isValidPrice(formatAmount(steps, maxDecimals), maxDecimals) && steps > 0n
  let below = floor
  while (below > 0n && !valid(below)) below -= 1n
  let above = floor + 1n
  while (!valid(above)) above += 1n
  return [below > 0n ? formatAmount(below, maxDecimals) : null, formatAmount(above, maxDecimals)]
}

/** A fixed sequence of price texts of every magnitude from 1e-8 to 1e6 with up to 9 decimals. */
function sampleTexts(): string[] {
  let seed = 20260101
  const next = (modulo: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    return seed % modulo
  }
  return Array.from({ length: 500 }, () => {
    const whole = next(3) === 0 ? "0" : String(next(10 ** next(7)))
    const fraction = Array.from({ length: next(10) }, () => next(10)).join("")
    return fraction === "" ? whole : `${whole}.${fraction}`
  })
}

describe("priceNeighbours", () => {
  test.each([
    ["123.456", 2, ["123.45", "123.46"]],
    ["12345.6", 1, ["12345", "12346"]],
    ["99999.5", 6, ["99999", "100000"]],
    ["100000.5", 6, ["100000", "100001"]],
    ["9.99995", 6, ["9.9999", "10"]],
    ["0.999999", 6, ["0.99999", "1"]],
    ["0.123456", 6, ["0.12345", "0.12346"]],
    ["0.0000012345", 6, ["0.000001", "0.000002"]],
    ["0.0000004", 6, [null, "0.000001"]],
    ["0.5", 0, [null, "1"]],
    ["1.5", 0, ["1", "2"]],
    ["1234.56", 8, ["1234.5", "1234.6"]],
    ["0.000123456", 8, ["0.00012345", "0.00012346"]],
  ] as const)("%s with %i decimals is off its step, between %p", (price, decimals, expected) => {
    expect(shown(priceNeighbours(decimal(price), decimals))).toEqual(expected as [string | null, string])
  })

  test.each([
    ["1", 0],
    ["100000", 0],
    ["123456", 6],
    ["99999.0", 0],
    ["1234.5", 1],
    ["1234.50000000", 1],
    ["12345", 3],
    ["0.99999", 6],
    ["0.12345", 6],
    ["0.000123", 6],
    ["0.000001", 6],
    ["0.00012345", 8],
    ["10.001", 3],
    ["9.9999", 4],
    ["0.5", 1],
  ] as const)("%s with %i decimals is on its step", (price, decimals) => {
    expect(priceNeighbours(decimal(price), decimals)).toBeNull()
  })

  test("five significant figures hold at every magnitude, and the sixth is off the step", () => {
    for (let exponent = -3; exponent <= 5; exponent++) {
      const scale = Math.max(4 - exponent, 0)
      const five = { units: 12345n * 10n ** BigInt(Math.max(exponent - 4, 0)), scale }
      expect(priceNeighbours(five, 8), `exponent ${exponent}`).toBeNull()
      if (exponent <= 4) {
        const six = { units: five.units * 10n + 1n, scale: scale + 1 }
        expect(priceNeighbours(six, 8), `exponent ${exponent}`).not.toBeNull()
      }
    }
  })

  test("agrees with the rule worked out by digits, and with the walk to the nearest valid price, on 500 prices", () => {
    for (const maxDecimals of [0, 1, 2, 3, 4]) {
      for (const text of sampleTexts()) {
        const neighbours = priceNeighbours(decimal(text), maxDecimals)
        const label = `${text} with ${maxDecimals} decimals`
        expect(neighbours === null, label).toBe(isValidPrice(text, maxDecimals))
        if (neighbours !== null) expect(shown(neighbours), label).toEqual(walked(text, maxDecimals))
      }
    }
  })

  test("the neighbours are valid and lie on either side of the price", () => {
    for (const text of sampleTexts()) {
      const price = decimal(text)
      const neighbours = priceNeighbours(price, 6)
      if (neighbours === null) continue
      expect(isValidPrice(formatExact(neighbours.above), 6), text).toBe(true)
      expect(compareDecimals(neighbours.above, price), text).toBeGreaterThan(0)
      if (neighbours.below !== null) {
        expect(isValidPrice(formatExact(neighbours.below), 6), text).toBe(true)
        expect(compareDecimals(neighbours.below, price), text).toBeLessThan(0)
      }
    }
  })
})

describe("sizeNeighbours", () => {
  test.each([
    ["1", 0, null],
    ["1.0", 0, null],
    ["1.5", 0, ["1", "2"]],
    ["0.5", 0, [null, "1"]],
    ["1.2300", 4, null],
    ["1.23456", 4, ["1.2345", "1.2346"]],
    ["0.00005", 4, [null, "0.0001"]],
    ["123456.789", 2, ["123456.78", "123456.79"]],
    ["0.123456789", 8, ["0.12345678", "0.12345679"]],
  ] as const)("%s with %i decimals", (size, decimals, expected) => {
    expect(shown(sizeNeighbours(decimal(size), decimals))).toEqual(expected as [string | null, string] | null)
  })

  test("has no limit on significant figures: a long whole size is valid", () => {
    expect(sizeNeighbours(decimal("123456789.12"), 2)).toBeNull()
  })
})

describe("snapToPriceStep", () => {
  test.each([
    ["90", 2, "above", "90"],
    ["89.9991", 2, "above", "90"],
    ["89.991", 2, "below", "89.99"],
    ["89.991", 2, "above", "90"],
    ["110.001", 2, "below", "110"],
    ["110.009", 2, "below", "110"],
    ["10.8899", 1, "below", "10.8"],
    ["1.1", 0, "below", "1"],
    ["0.9", 0, "above", "1"],
    ["89999.1", 6, "above", "90000"],
  ] as const)("%s with %i decimals moves %s to %s", (price, decimals, direction, expected) => {
    expect(formatExact(snapToPriceStep(decimal(price), decimals, direction))).toBe(expected)
  })

  test("a price on the step stays, without trailing zeros", () => {
    expect(snapToPriceStep(decimal("12.500"), 3, "below")).toEqual({ units: 125n, scale: 1 })
  })
})

describe("trimDecimal", () => {
  test("drops the trailing zeros of a fraction and keeps a whole number's", () => {
    expect(trimDecimal(decimal("1.2500"))).toEqual({ units: 125n, scale: 2 })
    expect(trimDecimal(decimal("100.00"))).toEqual({ units: 100n, scale: 0 })
    expect(trimDecimal(decimal("100"))).toEqual({ units: 100n, scale: 0 })
    expect(trimDecimal(decimal("0.000"))).toEqual({ units: 0n, scale: 0 })
  })
})
