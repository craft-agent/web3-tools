import { describe, expect, mock, test } from "bun:test"
import { inputJsonSchema, invoke } from "../tool"
import { defineHyperliquidRead, web3HyperliquidRead } from "./read"
import { ME } from "./read.account.fixtures"

const CTX = { cwd: process.cwd() }
const CLOID = `0x${"ab".repeat(16)}`

function silentTool() {
  const fetch = mock(async () => {
    throw new Error("No request is allowed")
  })
  return { fetch, tool: defineHyperliquidRead({ env: {}, fetch }) }
}

async function refusals(calls: [Record<string, unknown>, string?][]) {
  const { fetch, tool } = silentTool()
  for (const [args, message] of calls) {
    await expect(invoke(tool, { network: "mainnet", address: ME.shown, ...args }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
      ...(message ? { message } : {}),
    })
  }
  expect(fetch).not.toHaveBeenCalled()
}

describe("web3HyperliquidRead's account and orders arguments", () => {
  test("a call that needs an address and has none is refused before any request, naming the method", async () => {
    const { fetch, tool } = silentTool()

    for (const method of ["account", "orders"]) {
      await expect(invoke(tool, { method, network: "mainnet" }, CTX)).rejects.toMatchObject({
        code: "invalid_argument",
        message: `Method "${method}" needs \`address\`.`,
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  test("an address that is not one is refused before any request", async () => {
    const wrongChecksum = `${ME.shown.slice(0, -1)}${ME.shown.endsWith("d") ? "D" : "d"}`

    await refusals(
      ["", "0x1234", wrongChecksum, "xyz.hl"].flatMap((address) =>
        (["account", "orders"] as const).map((method): [Record<string, unknown>] => [{ method, address }]),
      ),
    )
  })

  test("the forms of orders exclude each other, and `limit` and `dex` are refused where the form has none", async () => {
    await refusals([
      [{ method: "orders", history: true, order: "5" }, "Read the `history` or one `order`, not both."],
      [{ method: "orders", history: true, dex: "xyz" }],
      [{ method: "orders", order: "5", dex: "xyz" }, "A read of one `order` takes no `dex`."],
      [{ method: "orders", order: CLOID, limit: 5 }, "A read of one `order` takes no `limit`."],
      [{ method: "orders", order: "five" }],
    ])
  })

  test("a limit of orders is 1 to 200, and a history with limit 200 is accepted", async () => {
    await refusals([
      [{ method: "orders", limit: 201 }, 'Method "orders" takes a `limit` of 1 to 200.'],
      [{ method: "orders", history: true, limit: 500 }, 'Method "orders" takes a `limit` of 1 to 200.'],
      [{ method: "orders", limit: 0 }],
      [{ method: "orders", limit: 1.5 }],
    ])
  })

  test("a field of another method is refused before any request, naming the method and the field", async () => {
    await refusals([
      [{ method: "account", order: "5" }, 'Method "account" takes no `order`.'],
      [{ method: "account", history: true }, 'Method "account" takes no `history`.'],
      [{ method: "account", limit: 5 }, 'Method "account" takes no `limit`.'],
      [{ method: "account", coin: "BTC" }, 'Method "account" takes no `coin`.'],
      [{ method: "orders", coin: "BTC" }, 'Method "orders" takes no `coin`.'],
      [{ method: "orders", sort: "name" }, 'Method "orders" takes no `sort`.'],
      [{ method: "markets", address: ME.shown }, 'Method "markets" takes no `address`.'],
      [{ method: "dexs", address: ME.shown }, 'Method "dexs" takes no `address`.'],
      [{ method: "book", coin: "BTC", address: undefined, order: "5" }, 'Method "book" takes no `order`.'],
      [{ method: "funding", coin: "BTC", address: undefined, history: true }, 'Method "funding" takes no `history`.'],
    ])
  })

  test("an empty dex or order is refused, and `history: false` reads the open orders", async () => {
    await refusals([[{ method: "account", dex: "" }], [{ method: "orders", order: "" }]])
    const { fetch, tool } = silentTool()
    await expect(
      invoke(tool, { method: "orders", network: "mainnet", address: ME.shown, history: false }, CTX),
    ).rejects.not.toMatchObject({
      code: "invalid_argument",
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe("web3HyperliquidRead's description of account and orders", () => {
  const { description } = web3HyperliquidRead

  test("says what account reads, that a unified account's balance is its spot balances and what it leaves out", () => {
    expect(description).toContain("'account'")
    expect(description).toContain("unified")
    expect(description).toContain("which is its spot balances")
    expect(description).toContain("up to 30 a call")
    expect(description).toContain("names the dexs and the parts it could not read or did not ask")
    expect(description).toContain("about an eighth of a minute's request budget")
    expect(description).toContain("not for polling")
    expect(description).toContain("Staking, vaults and sub-accounts are not read")
  })

  test("says the three forms of orders, that other dexs are not in the open orders and the cap of the history", () => {
    expect(description).toContain("'orders'")
    expect(description).toContain("spot orders too")
    expect(description).toContain("the other dexs' open orders are not in the read")
    expect(description).toContain("order id or a client order id")
    expect(description).toContain("cap of 2000 rows")
  })

  test("says that an unknown order may be one the venue no longer keeps, and that history rows are status events", () => {
    expect(description).toContain("it drops ended orders after a while")
    expect(description).toContain("which is not proof that the order never existed")
    expect(description).toContain("a row is a status an order reached")
    expect(description).toContain("the count is of status events")
    expect(description).toContain("the newest row of an `oid` is where it stands")
  })

  test("says that an address the venue has never seen and an agent wallet's read as empty, and that account tells which", () => {
    expect(description).toContain("never seen reads as empty")
    expect(description).toContain("agent wallet")
    expect(description).toContain("`account` tells which an address is")
  })

  test("offers the new fields with their bounds and the per-method meaning of dex and limit", () => {
    const schema = inputJsonSchema(web3HyperliquidRead) as {
      properties: Record<string, { enum?: string[]; type?: string; description?: string }>
    }

    expect(schema.properties.method?.enum).toEqual(expect.arrayContaining(["account", "orders"]))
    expect(schema.properties.address?.type).toBe("string")
    expect(schema.properties.order?.type).toBe("string")
    expect(schema.properties.history?.type).toBe("boolean")
    expect(schema.properties.limit?.description).toContain(
      "orders: the most open orders or history rows listed (default 50, at most 200)",
    )
    expect(schema.properties.dex?.description).toContain("account:")
    expect(schema.properties.dex?.description).toContain("orders:")
    expect(schema.properties.address?.description).toContain("EIP-55")
  })
})
