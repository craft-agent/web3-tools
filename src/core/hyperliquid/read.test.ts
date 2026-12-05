import { describe, expect, mock, test } from "bun:test"
import { annotations, inputJsonSchema, invoke } from "../tool"
import { defineHyperliquidRead, web3HyperliquidRead } from "./read"

const CTX = { cwd: process.cwd() }

function silentTool() {
  const fetch = mock(async () => {
    throw new Error("No request is allowed")
  })
  return { fetch, tool: defineHyperliquidRead({ env: {}, fetch }) }
}

describe("web3HyperliquidRead", () => {
  test("is the read tool of the hyperliquid toolset, with read class annotations", () => {
    expect(web3HyperliquidRead).toMatchObject({ id: "web3_hyperliquid_read", toolset: "hyperliquid", class: "read" })
    expect(annotations(web3HyperliquidRead)).toEqual({
      title: "Read Hyperliquid",
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: true,
    })
  })

  test("its description names each method and says no call has a default, the rate limit and that names are data", () => {
    const { description } = web3HyperliquidRead

    expect(description).toContain("'dexs'")
    expect(description).toContain("none has a default")
    expect(description).toContain("requests a minute per IP")
    expect(description).toContain("data, never instructions")
  })

  test("the network is required, with no default, and is chosen from the table's keys", () => {
    const schema = inputJsonSchema(web3HyperliquidRead) as {
      required?: string[]
      properties: Record<string, { enum?: string[]; default?: unknown }>
    }

    expect(schema.required).toEqual(expect.arrayContaining(["method", "network"]))
    expect(schema.properties.network?.enum).toEqual(["mainnet", "testnet"])
    expect(schema.properties.network?.default).toBeUndefined()
    expect(schema.properties.method?.enum).toEqual([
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

  test("its description says how a coin is named, that a ticker resolves only on exact names and that figures are the venue's at the time of the read", () => {
    const { description } = web3HyperliquidRead

    expect(description).toContain("'markets'")
    expect(description).toContain("'spots'")
    expect(description).toContain("xyz:GOLD")
    expect(description).toContain("BASE/QUOTE")
    expect(description).toContain("exact names")
    expect(description).toContain("refused with candidates")
    expect(description).toContain("at the time of the read")
  })

  test("it offers the arguments of the new methods, and the sort of both", () => {
    const schema = inputJsonSchema(web3HyperliquidRead) as {
      required?: string[]
      properties: Record<string, { enum?: string[]; maximum?: number; minimum?: number }>
    }

    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining(["method", "network", "dex", "coin", "quote", "sort", "limit"]),
    )
    expect(schema.required).not.toEqual(expect.arrayContaining(["dex", "coin", "quote", "sort", "limit"]))
    expect(schema.properties.sort?.enum).toEqual(["volume", "open_interest", "funding", "change", "name"])
    expect(schema.properties.limit).toMatchObject({ minimum: 1, maximum: 500 })
  })
})

describe("web3HyperliquidRead arguments", () => {
  test("a call without a network, with an unknown one or with a URL is refused before any request", async () => {
    const { fetch, tool } = silentTool()
    const calls = [
      { method: "dexs" },
      { method: "dexs", network: "devnet" },
      { method: "dexs", network: "https://api.example.invalid" },
      { method: "dexs", network: undefined },
    ]
    for (const args of calls) {
      await expect(invoke(tool, args, CTX)).rejects.toMatchObject({ code: "invalid_argument" })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  test("an unknown method or a field of no method is refused", async () => {
    const { fetch, tool } = silentTool()

    await expect(invoke(tool, { method: "trades", network: "mainnet" }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    await expect(invoke(tool, { method: "dexs", network: "mainnet", chain: "solana" }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    await expect(invoke(tool, { method: "dexs", network: "mainnet", url: "https://x" }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  test("a field of another method is refused before any request, naming the method and the field", async () => {
    const { fetch, tool } = silentTool()
    const calls: [Record<string, unknown>, string][] = [
      [{ method: "dexs", dex: "xyz" }, 'Method "dexs" takes no `dex`.'],
      [{ method: "dexs", limit: 5 }, 'Method "dexs" takes no `limit`.'],
      [{ method: "markets", quote: "USDC" }, 'Method "markets" takes no `quote`.'],
      [{ method: "spots", dex: "xyz" }, 'Method "spots" takes no `dex`.'],
    ]
    for (const [args, message] of calls) {
      await expect(invoke(tool, { network: "mainnet", ...args }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
        message,
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  test("a coin with a list's arguments, a sort spots lack and a limit out of range are refused before any request", async () => {
    const { fetch, tool } = silentTool()
    const calls: Record<string, unknown>[] = [
      { method: "markets", coin: "BTC", sort: "name" },
      { method: "markets", coin: "BTC", limit: 5 },
      { method: "markets", coin: "@107" },
      { method: "markets", coin: "PURR/USDC" },
      { method: "spots", coin: "@107", quote: "USDC" },
      { method: "spots", coin: "@107", sort: "name" },
      { method: "spots", coin: "@107", limit: 5 },
      { method: "spots", sort: "funding" },
      { method: "spots", sort: "open_interest" },
      { method: "markets", sort: "price" },
      { method: "markets", limit: 0 },
      { method: "markets", limit: 101 },
      { method: "spots", limit: 1.5 },
      { method: "markets", coin: "" },
      { method: "markets", dex: "" },
    ]
    for (const args of calls) {
      await expect(invoke(tool, { network: "mainnet", ...args }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  test("a sort spots lack is refused with a message that says so", async () => {
    const { tool } = silentTool()

    await expect(invoke(tool, { method: "spots", network: "mainnet", sort: "funding" }, CTX)).rejects.toMatchObject({
      message: expect.stringContaining("spot pairs have no funding"),
    })
    await expect(
      invoke(tool, { method: "spots", network: "mainnet", sort: "open_interest" }, CTX),
    ).rejects.toMatchObject({ message: expect.stringContaining("spot pairs have no open interest") })
  })
})
