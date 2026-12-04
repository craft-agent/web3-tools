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
    expect(schema.properties.method?.enum).toEqual(["dexs"])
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

    await expect(invoke(tool, { method: "markets", network: "mainnet" }, CTX)).rejects.toMatchObject({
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
})
