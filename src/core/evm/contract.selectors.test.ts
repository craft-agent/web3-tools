import { describe, expect, test } from "bun:test"
import { hexToBytes } from "@noble/curves/utils.js"
import { MAX_SELECTORS, scrapeSelectors } from "./contract.selectors"

const code = (hex: string) => hexToBytes(hex.replace(/\s+/g, ""))

describe("scrapeSelectors", () => {
  test("a dispatcher: PUSH4 selector, EQ (also behind a DUP), in order and each once", () => {
    const dispatcher = code(`
      6080604052 60003560e01c
      80 63 a9059cbb 14 61001f 57
      63 70a08231 14 61002a 57
      80 63 18160ddd 81 14 61003c 57
      63 a9059cbb 14 61004d 57
    `)
    expect(scrapeSelectors(dispatcher)).toEqual({ selectors: ["0xa9059cbb", "0x70a08231", "0x18160ddd"], omitted: 0 })
  })

  test("a PUSH4 without an EQ near it is no selector", () => {
    expect(scrapeSelectors(code("63 deadbeef 60 01 60 02 57 14"))).toEqual({ selectors: [], omitted: 0 })
    expect(scrapeSelectors(code("63 deadbeef 61 14 14 57"))).toEqual({ selectors: [], omitted: 0 })
  })

  test("push data is skipped, so a data byte is never read as an opcode", () => {
    const hidden = code(`7f 63 11223344 14 ${"00".repeat(26)} 00`)
    expect(hidden.length).toBe(1 + 32 + 1)
    expect(scrapeSelectors(hidden)).toEqual({ selectors: [], omitted: 0 })
    const behind = code("61 6314 63 a9059cbb 14")
    expect(scrapeSelectors(behind).selectors).toEqual(["0xa9059cbb"])
    const eqInData = code("63 12345678 61 1400 00")
    expect(scrapeSelectors(eqInData).selectors).toEqual([])
  })

  test("a selector cut off by the end of the code is ignored", () => {
    expect(scrapeSelectors(code("63 112233"))).toEqual({ selectors: [], omitted: 0 })
    expect(scrapeSelectors(code("63 11223344"))).toEqual({ selectors: [], omitted: 0 })
    expect(scrapeSelectors(code("63 11223344 14")).selectors).toEqual(["0x11223344"])
    expect(scrapeSelectors(new Uint8Array())).toEqual({ selectors: [], omitted: 0 })
  })

  test("at most 120 selectors are kept and the rest counted", () => {
    const many = Array.from({ length: MAX_SELECTORS + 5 }, (_, index) => `63 ${index.toString(16).padStart(8, "0")} 14`)
    const { selectors, omitted } = scrapeSelectors(code(many.join(" ")))
    expect(selectors).toHaveLength(MAX_SELECTORS)
    expect(selectors[0]).toBe("0x00000000")
    expect(omitted).toBe(5)
  })
})
