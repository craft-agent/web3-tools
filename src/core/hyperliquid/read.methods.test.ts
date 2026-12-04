import { describe, expect, mock, test } from "bun:test"
import { inputJsonSchema, invoke } from "../tool"
import { defineHyperliquidRead, web3HyperliquidRead } from "./read"

const CTX = { cwd: process.cwd() }
const INTERVALS = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "8h", "12h", "1d", "3d", "1w", "1M"]

function silentTool() {
  const fetch = mock(async () => {
    throw new Error("No request is allowed")
  })
  return { fetch, tool: defineHyperliquidRead({ env: {}, fetch }) }
}

describe("web3HyperliquidRead's book, candles and funding", () => {
  test("its description says how each is read, that a book shows at most 20 levels a side and that the venue keeps only the newest 5000 candles", () => {
    const { description } = web3HyperliquidRead

    for (const method of ["'book'", "'candles'", "'funding'"]) expect(description).toContain(method)
    expect(description).toContain("at most 20 levels a side")
    expect(description).toContain("only the newest 5000 candles of an interval")
    expect(description).toContain("`next_cursor` continues with the candles before the page")
    expect(description).toContain("ISO 8601 dates or date-times with a zone, never a bare number")
    expect(description).toContain("not a forecast")
    expect(description).toContain("at the time of the read")
    expect(description).toContain("data, never instructions")
  })

  test("it offers their arguments, each with its bounds, and says per method what a limit is", () => {
    const schema = inputJsonSchema(web3HyperliquidRead) as {
      required?: string[]
      properties: Record<string, { enum?: string[]; maximum?: number; minimum?: number; description?: string }>
    }

    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining(["levels", "sig_figs", "interval", "start", "end", "cursor"]),
    )
    expect(schema.required).toEqual(expect.arrayContaining(["method", "network"]))
    expect(schema.required).not.toEqual(expect.arrayContaining(["interval"]))
    expect(schema.properties.interval?.enum).toEqual(INTERVALS)
    expect(schema.properties.levels).toMatchObject({ minimum: 1, maximum: 20 })
    expect(schema.properties.sig_figs).toMatchObject({ minimum: 2, maximum: 5 })
    expect(schema.properties.limit?.description).toContain("default 20, at most 100")
    expect(schema.properties.limit?.description).toContain("default 100, at most 500")
  })

  test("it returns each method's result under its own name", () => {
    const output = web3HyperliquidRead.output.shape

    expect(Object.keys(output)).toEqual([
      "dexs",
      "markets",
      "spots",
      "book",
      "candles",
      "funding",
      "account",
      "orders",
      "fills",
      "payments",
      "ledger",
      "performance",
      "review",
    ])
  })
})

describe("web3HyperliquidRead arguments of book, candles and funding", () => {
  test("a field of another method is refused before any request, naming the method and the field", async () => {
    const { fetch, tool } = silentTool()
    const calls: [Record<string, unknown>, string][] = [
      [{ method: "book", coin: "BTC", interval: "1h" }, 'Method "book" takes no `interval`.'],
      [{ method: "book", coin: "BTC", limit: 5 }, 'Method "book" takes no `limit`.'],
      [{ method: "book", coin: "BTC", start: "2026-06-01" }, 'Method "book" takes no `start`.'],
      [{ method: "book", coin: "BTC", cursor: "x" }, 'Method "book" takes no `cursor`.'],
      [{ method: "candles", coin: "BTC", interval: "1h", levels: 5 }, 'Method "candles" takes no `levels`.'],
      [{ method: "candles", coin: "BTC", interval: "1h", sig_figs: 3 }, 'Method "candles" takes no `sig_figs`.'],
      [{ method: "candles", coin: "BTC", interval: "1h", quote: "USDC" }, 'Method "candles" takes no `quote`.'],
      [{ method: "funding", coin: "BTC", interval: "1h" }, 'Method "funding" takes no `interval`.'],
      [{ method: "funding", coin: "BTC", levels: 5 }, 'Method "funding" takes no `levels`.'],
      [{ method: "funding", coin: "BTC", sort: "name" }, 'Method "funding" takes no `sort`.'],
      [{ method: "markets", interval: "1h" }, 'Method "markets" takes no `interval`.'],
      [{ method: "markets", cursor: "x" }, 'Method "markets" takes no `cursor`.'],
      [{ method: "spots", start: "2026-06-01" }, 'Method "spots" takes no `start`.'],
      [{ method: "dexs", levels: 5 }, 'Method "dexs" takes no `levels`.'],
    ]
    for (const [args, message] of calls) {
      await expect(invoke(tool, { network: "mainnet", ...args }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
        message,
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  test("what a method needs is named when it is missing", async () => {
    const { fetch, tool } = silentTool()
    const calls: [Record<string, unknown>, string][] = [
      [{ method: "book" }, 'Method "book" needs `coin`.'],
      [{ method: "candles", interval: "1h" }, 'Method "candles" needs `coin`.'],
      [{ method: "candles", coin: "BTC" }, 'Method "candles" needs `interval`.'],
      [{ method: "funding" }, 'Method "funding" needs `coin`.'],
    ]
    for (const [args, message] of calls) {
      await expect(invoke(tool, { network: "mainnet", ...args }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
        message,
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  test("a limit out of the method's own bounds is refused before any request, and one within them is not", async () => {
    const { fetch, tool } = silentTool()
    const refused: [Record<string, unknown>, string?][] = [
      [{ method: "markets", limit: 101 }, 'Method "markets" takes a `limit` of 1 to 100.'],
      [{ method: "markets", limit: 500 }, 'Method "markets" takes a `limit` of 1 to 100.'],
      [{ method: "spots", limit: 101 }, 'Method "spots" takes a `limit` of 1 to 100.'],
      [{ method: "candles", coin: "BTC", interval: "1h", limit: 501 }],
      [{ method: "funding", coin: "BTC", limit: 501 }],
      [{ method: "candles", coin: "BTC", interval: "1h", limit: 0 }],
      [{ method: "funding", coin: "BTC", limit: 1.5 }],
      [{ method: "book", coin: "BTC", levels: 21 }],
      [{ method: "book", coin: "BTC", levels: 0 }],
      [{ method: "book", coin: "BTC", sig_figs: 1 }],
      [{ method: "book", coin: "BTC", sig_figs: 6 }],
      [{ method: "candles", coin: "BTC", interval: "2m" }],
      [{ method: "candles", coin: "BTC", interval: "1H" }],
      [{ method: "candles", coin: "", interval: "1h" }],
    ]
    for (const [args, message] of refused) {
      await expect(invoke(tool, { network: "mainnet", ...args }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
        ...(message ? { message } : {}),
      })
    }
    expect(fetch).not.toHaveBeenCalled()

    const accepted = [
      { method: "markets", limit: 100 },
      { method: "candles", coin: "BTC", interval: "1h", limit: 500 },
      { method: "funding", coin: "BTC", limit: 500 },
    ]
    for (const args of accepted) {
      await expect(invoke(tool, { network: "mainnet", ...args }, CTX)).rejects.not.toMatchObject({
        code: "invalid_argument",
      })
    }
    expect(fetch).toHaveBeenCalledTimes(accepted.length)
  })

  test("a time that is not an ISO 8601 date or date-time with a zone is refused before any request", async () => {
    const { fetch, tool } = silentTool()

    for (const start of ["1781000000", "yesterday", "2026-06-01T00:00:00", "06/01/2026"]) {
      await expect(
        invoke(tool, { method: "candles", network: "mainnet", coin: "BTC", interval: "1h", start }, CTX),
      ).rejects.toMatchObject({ code: "invalid_argument", message: expect.stringContaining("`start`") })
    }
    expect(fetch).not.toHaveBeenCalled()
  })
})
