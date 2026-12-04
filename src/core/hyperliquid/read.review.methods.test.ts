import { describe, expect, mock, test } from "bun:test"
import { inputJsonSchema, invoke } from "../tool"
import { defineHyperliquidRead, web3HyperliquidRead } from "./read"

const CTX = { cwd: process.cwd() }
const ADDRESS = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed"

function silentTool() {
  const fetch = mock(async () => {
    throw new Error("No request is allowed")
  })
  return { fetch, tool: defineHyperliquidRead({ env: {}, fetch }) }
}

describe("web3HyperliquidRead's review", () => {
  test("its description says what it sums, its budget and cost, that it adds no finding and converts nothing", () => {
    const { description } = web3HyperliquidRead

    expect(description).toContain("'review'")
    expect(description).toContain("adds no finding, score or advice and converts nothing between tokens")
    expect(description).toContain("in at most 2 requests (up to 4000 fills)")
    expect(description).toContain("in at most 4 (up to 2000)")
    expect(description).toContain("about a tenth of a minute's request budget")
    expect(description).toContain("up to about a third of it")
    expect(description).toContain("for a spot pair, which has no funding, no funding is asked for")
    expect(description).toContain("another account's that it traded against")
    expect(description).toContain("realized only")
    expect(description).toContain("unrealized PnL is in `account`")
    expect(description).toContain("The venue's newest 10000 fills rule holds here too")
    expect(description).toContain("`account` tells which an address is")
  })

  test("its output holds the result under `review`, optional, and the method is offered", () => {
    const schema = inputJsonSchema(web3HyperliquidRead) as { properties: Record<string, { enum?: string[] }> }

    expect(web3HyperliquidRead.output.shape.review.isOptional()).toBe(true)
    expect(schema.properties.method?.enum).toContain("review")
  })

  test("a field of another method is refused before any request, naming the method and the field", async () => {
    const { fetch, tool } = silentTool()
    const calls: [Record<string, unknown>, string][] = [
      [{ limit: 5 }, 'Method "review" takes no `limit`.'],
      [{ cursor: "x" }, 'Method "review" takes no `cursor`.'],
      [{ aggregate: true }, 'Method "review" takes no `aggregate`.'],
      [{ period: "day" }, 'Method "review" takes no `period`.'],
      [{ interval: "1h" }, 'Method "review" takes no `interval`.'],
      [{ order: "5" }, 'Method "review" takes no `order`.'],
      [{ history: true }, 'Method "review" takes no `history`.'],
      [{ sort: "name" }, 'Method "review" takes no `sort`.'],
    ]
    for (const [args, message] of calls) {
      await expect(
        invoke(tool, { method: "review", network: "mainnet", address: ADDRESS, ...args }, CTX),
      ).rejects.toMatchObject({ code: "invalid_argument", message })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  test("the address is needed and checked, and a time must be ISO 8601 with a zone, before any request", async () => {
    const { fetch, tool } = silentTool()
    const calls: [Record<string, unknown>, string][] = [
      [{ method: "review" }, 'Method "review" needs `address`.'],
      [{ method: "review", address: "0x1234" }, "address"],
      [{ method: "review", address: ADDRESS, start: "1781000000" }, "`start`"],
      [{ method: "review", address: ADDRESS, end: "2026-06-01T00:00:00" }, "`end`"],
    ]
    for (const [args, message] of calls) {
      await expect(invoke(tool, { network: "mainnet", ...args }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
        message: expect.stringContaining(message),
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })
})
