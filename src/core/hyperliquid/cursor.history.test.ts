import { describe, expect, test } from "bun:test"
import {
  assertHistoryFilters,
  decodeCursor,
  decodeHistoryCursor,
  encodeCursor,
  type HistoryCursor,
  type PageCursor,
} from "./cursor"

const ADDRESS = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"
const CURSOR: HistoryCursor = {
  method: "fills",
  network: "mainnet",
  address: ADDRESS,
  coin: "xyz:GOLD",
  aggregate: true,
  start: Date.UTC(2026, 5, 1),
  end: Date.UTC(2026, 5, 2),
  from: Date.UTC(2026, 5, 1, 6),
  skip: 3,
}
const SCOPE = { method: "fills", network: "mainnet", address: ADDRESS } as const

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

describe("a history cursor", () => {
  test("is an opaque text that decodes to what it was made from, with or without a coin", () => {
    expect(encodeCursor(CURSOR)).toMatch(/^[\w-]+$/)
    expect(decodeHistoryCursor(encodeCursor(CURSOR), SCOPE)).toEqual(CURSOR)
    const plain: HistoryCursor = { ...CURSOR, method: "ledger", coin: null, aggregate: false, skip: 0 }

    expect(decodeHistoryCursor(encodeCursor(plain), { ...SCOPE, method: "ledger" })).toEqual(plain)
  })

  test.each([
    ["text that is not base64 JSON", "not a cursor"],
    ["an empty text", ""],
    ["a key the cursor has not", textOf({ ...CURSOR, extra: 1 })],
    ["a missing key", textOf({ ...CURSOR, skip: undefined })],
    ["a skip that is negative", textOf({ ...CURSOR, skip: -1 })],
    ["a skip that is no whole number", textOf({ ...CURSOR, skip: 1.5 })],
    ["a place before the window's start", textOf({ ...CURSOR, from: CURSOR.start - 1 })],
    ["a place after the window's end", textOf({ ...CURSOR, from: CURSOR.end + 1 })],
    ["an address in capitals", textOf({ ...CURSOR, address: ADDRESS.toUpperCase().replace("0X", "0x") })],
    ["an address that is too short", textOf({ ...CURSOR, address: "0x12" })],
    ["a coin that is no text", textOf({ ...CURSOR, coin: 5 })],
    ["an aggregate flag that is no boolean", textOf({ ...CURSOR, aggregate: "yes" })],
    [
      "a cursor of the backward kind",
      textOf({ method: "funding", network: "mainnet", coin: "BTC", interval: null, start: 1, end: 2 }),
    ],
    ["a text longer than any cursor", "A".repeat(5000)],
  ])("%s is refused as one this tool did not give", (_label, text) => {
    const error = refusal(() => decodeHistoryCursor(text, SCOPE))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain("`next_cursor`")
  })

  test.each([
    ["method", { ...SCOPE, method: "payments" }],
    ["network", { ...SCOPE, network: "testnet" }],
    ["address", { ...SCOPE, address: "0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359" }],
  ] as const)("made for another %s is refused, saying to use it as given with the same arguments", (what, scope) => {
    const error = refusal(() => decodeHistoryCursor(encodeCursor(CURSOR), scope))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain(`another ${what}`)
    expect(error.message).toContain("as given, with the same arguments")
  })

  test("is refused by a read of another kind as made for another method, and the other way round", () => {
    const candles: PageCursor = { method: "candles", network: "mainnet", coin: "BTC", interval: "1h", start: 1, end: 2 }

    expect(refusal(() => decodeHistoryCursor(encodeCursor(candles), SCOPE)).message).toContain("another method")
    expect(
      refusal(() => decodeCursor(encodeCursor(CURSOR), { method: "candles", network: "mainnet", interval: "1h" }))
        .message,
    ).toContain("another method")
  })

  test("is checked against the coin filter and the `aggregate` setting the call resolved", () => {
    expect(() => assertHistoryFilters(CURSOR, { coin: "xyz:GOLD", aggregate: true })).not.toThrow()
    const coin = refusal(() => assertHistoryFilters(CURSOR, { coin: "BTC", aggregate: true }))
    const none = refusal(() => assertHistoryFilters(CURSOR, { coin: null, aggregate: true }))
    const aggregate = refusal(() => assertHistoryFilters(CURSOR, { coin: "xyz:GOLD", aggregate: false }))

    expect(coin.message).toContain("another coin")
    expect(none.message).toContain("another coin")
    expect(aggregate.message).toContain("another `aggregate` setting")
    expect(aggregate.code).toBe("invalid_argument")
  })
})
