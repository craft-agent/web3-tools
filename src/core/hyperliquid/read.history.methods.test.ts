import { describe, expect, mock, test } from "bun:test"
import { inputJsonSchema, invoke } from "../tool"
import { defineHyperliquidRead, web3HyperliquidRead } from "./read"

const CTX = { cwd: process.cwd() }
const ADDRESS = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed"
const PERIODS = ["day", "week", "month", "all_time", "perp_day", "perp_week", "perp_month", "perp_all_time"]

function silentTool() {
  const fetch = mock(async () => {
    throw new Error("No request is allowed")
  })
  return { fetch, tool: defineHyperliquidRead({ env: {}, fetch }) }
}

describe("web3HyperliquidRead's fills, payments, ledger and performance", () => {
  test("its description says that history pages forward and oldest first, the signs, the 10000 rule and what the ledger returns", () => {
    const { description } = web3HyperliquidRead

    for (const method of ["'fills'", "'payments'", "'ledger'", "'performance'"]) expect(description).toContain(method)
    expect(description).toContain("history pages forward")
    expect(description).toContain("oldest first")
    expect(description).toContain("fee (negative is a rebate")
    expect(description).toContain("a negative amount is paid by the account and a positive one received")
    expect(description).toContain("newest 10000 fills, so a window that reaches before them reads as if it had none")
    expect(description).toContain("returned with its fields as they are, never dropped")
    expect(description).toContain("not an account statement")
    expect(description).toContain("An address the venue has never seen reads as empty")
    expect(description).toContain("`account` tells which an address is")
    expect(description).toContain("at the times it sampled")
    expect(description).toContain("whole balance")
  })

  test("it offers `aggregate` and `period` with their values, and says per method what a limit is", () => {
    const schema = inputJsonSchema(web3HyperliquidRead) as {
      properties: Record<string, { enum?: string[]; type?: string; maximum?: number; description?: string }>
    }

    expect(schema.properties.aggregate?.type).toBe("boolean")
    expect(schema.properties.period?.enum).toEqual(PERIODS)
    expect(schema.properties.method?.enum).toEqual(
      expect.arrayContaining(["fills", "payments", "ledger", "performance"]),
    )
    expect(schema.properties.limit?.description).toContain(
      "fills, payments: the most rows a page holds (default 100, at most 500)",
    )
    expect(schema.properties.limit?.description).toContain(
      "ledger: the most entries a page holds (default 50, at most 200)",
    )
    expect(schema.properties.cursor?.description).toContain("to read the page after it")
  })

  test("its output holds each new method's result under its own name, each optional", () => {
    const { shape } = web3HyperliquidRead.output

    for (const name of ["fills", "payments", "ledger", "performance"]) {
      expect(shape).toHaveProperty(name)
      expect(shape[name as "fills"].isOptional()).toBe(true)
    }
  })
})

describe("arguments of fills, payments, ledger and performance", () => {
  test("a field of another method is refused before any request, naming the method and the field", async () => {
    const { fetch, tool } = silentTool()
    const calls: [Record<string, unknown>, string][] = [
      [{ method: "fills", interval: "1h" }, 'Method "fills" takes no `interval`.'],
      [{ method: "fills", period: "day" }, 'Method "fills" takes no `period`.'],
      [{ method: "fills", order: "5" }, 'Method "fills" takes no `order`.'],
      [{ method: "fills", history: true }, 'Method "fills" takes no `history`.'],
      [{ method: "payments", aggregate: true }, 'Method "payments" takes no `aggregate`.'],
      [{ method: "payments", sort: "name" }, 'Method "payments" takes no `sort`.'],
      [{ method: "ledger", coin: "BTC" }, 'Method "ledger" takes no `coin`.'],
      [{ method: "ledger", dex: "xyz" }, 'Method "ledger" takes no `dex`.'],
      [{ method: "ledger", aggregate: false }, 'Method "ledger" takes no `aggregate`.'],
      [{ method: "performance", limit: 5 }, 'Method "performance" takes no `limit`.'],
      [{ method: "performance", start: "2026-06-01" }, 'Method "performance" takes no `start`.'],
      [{ method: "performance", cursor: "x" }, 'Method "performance" takes no `cursor`.'],
      [{ method: "account", aggregate: true }, 'Method "account" takes no `aggregate`.'],
      [{ method: "orders", period: "day" }, 'Method "orders" takes no `period`.'],
      [{ method: "candles", coin: "BTC", interval: "1h", aggregate: true }, 'Method "candles" takes no `aggregate`.'],
      [{ method: "markets", period: "day" }, 'Method "markets" takes no `period`.'],
    ]
    for (const [args, message] of calls) {
      const address = ["candles", "markets"].includes(args.method as string) ? {} : { address: ADDRESS }
      await expect(invoke(tool, { network: "mainnet", ...address, ...args }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
        message,
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  test("a limit out of the method's own bounds is refused before any request, and one within them is not", async () => {
    const { fetch, tool } = silentTool()
    const refused: [Record<string, unknown>, string?][] = [
      [{ method: "ledger", limit: 201 }, 'Method "ledger" takes a `limit` of 1 to 200.'],
      [{ method: "ledger", limit: 500 }, 'Method "ledger" takes a `limit` of 1 to 200.'],
      [{ method: "fills", limit: 501 }],
      [{ method: "payments", limit: 501 }],
      [{ method: "fills", limit: 0 }],
      [{ method: "ledger", limit: 1.5 }],
      [{ method: "performance", period: "allTime" }],
      [{ method: "performance", period: "" }],
      [{ method: "fills", aggregate: "yes" }],
    ]
    for (const [args, message] of refused) {
      await expect(invoke(tool, { network: "mainnet", address: ADDRESS, ...args }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
        ...(message ? { message } : {}),
      })
    }
    expect(fetch).not.toHaveBeenCalled()

    const accepted = [
      { method: "fills", limit: 500 },
      { method: "payments", limit: 500 },
      { method: "ledger", limit: 200 },
      { method: "ledger", limit: 1 },
      { method: "fills", aggregate: true },
      { method: "performance", period: "perp_all_time" },
    ]
    for (const args of accepted) {
      await expect(invoke(tool, { network: "mainnet", address: ADDRESS, ...args }, CTX)).rejects.not.toMatchObject({
        code: "invalid_argument",
      })
    }
    expect(fetch).toHaveBeenCalledTimes(accepted.length)
  })
})
