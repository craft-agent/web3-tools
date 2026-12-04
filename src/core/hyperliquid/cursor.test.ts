import { describe, expect, test } from "bun:test"
import { assertCursorCoin, decodeCursor, encodeCursor, type PageCursor } from "./cursor"

const CURSOR: PageCursor = {
  method: "candles",
  network: "mainnet",
  coin: "xyz:GOLD",
  interval: "1h",
  start: Date.UTC(2026, 10, 1),
  end: Date.UTC(2026, 11, 1) - 1,
}
const SCOPE = { method: "candles", network: "mainnet", interval: "1h" } as const

function refusal(run: () => unknown): Error & { code?: string } {
  try {
    run()
  } catch (error) {
    return error as Error & { code?: string }
  }
  throw new Error("The cursor was accepted")
}

function textOf(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url")
}

describe("a cursor", () => {
  test("is an opaque text that decodes to what it was made from", () => {
    const text = encodeCursor(CURSOR)

    expect(text).toMatch(/^[\w-]+$/)
    expect(decodeCursor(text, SCOPE)).toEqual(CURSOR)
  })

  test("of a read with no interval carries none", () => {
    const funding: PageCursor = { ...CURSOR, method: "funding", interval: null }

    expect(decodeCursor(encodeCursor(funding), { method: "funding", network: "mainnet", interval: null })).toEqual(
      funding,
    )
  })

  test.each([
    ["text that is not base64 JSON", "not a cursor"],
    ["an empty text", ""],
    ["JSON that is no cursor", textOf({ hello: "world" })],
    ["a list", textOf([1, 2])],
    ["null", textOf(null)],
    ["a key the cursor has not", textOf({ ...CURSOR, extra: 1 })],
    ["a missing key", textOf({ ...CURSOR, coin: undefined })],
    ["a time that is no whole number", textOf({ ...CURSOR, start: 1.5 })],
    ["a negative time", textOf({ ...CURSOR, start: -1 })],
    ["a start after its end", textOf({ ...CURSOR, start: CURSOR.end + 1 })],
    ["an unknown method", textOf({ ...CURSOR, method: "book" })],
    ["an unknown network", textOf({ ...CURSOR, network: "devnet" })],
    ["a coin that is no text", textOf({ ...CURSOR, coin: 5 })],
    ["a text longer than any cursor", "A".repeat(5000)],
  ])("%s is refused as one this tool did not give", (_label, text) => {
    const error = refusal(() => decodeCursor(text, SCOPE))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain("`next_cursor`")
  })

  test.each([
    ["method", { method: "funding", network: "mainnet", interval: "1h" }],
    ["network", { method: "candles", network: "testnet", interval: "1h" }],
    ["interval", { method: "candles", network: "mainnet", interval: "1d" }],
    ["interval", { method: "candles", network: "mainnet", interval: null }],
  ] as const)("made for another %s is refused, saying to use it as given with the same arguments", (what, scope) => {
    const error = refusal(() => decodeCursor(encodeCursor(CURSOR), scope))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain(`another ${what}`)
    expect(error.message).toContain("as given, with the same arguments")
  })

  test("is checked against the coin the call resolved, by the venue's name for it", () => {
    expect(() => assertCursorCoin(CURSOR, "xyz:GOLD")).not.toThrow()
    const error = refusal(() => assertCursorCoin(CURSOR, "BTC"))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain("another coin")
  })
})
