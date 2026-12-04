import { describe, expect, test } from "bun:test"
import { shown } from "../http/client.fixtures"
import { toolError } from "../rpc/client.fixtures"
import { ME, accountRig, populateDexs } from "./read.account.fixtures"

const OPEN_ORDER = { coin: "BTC", side: "B" as const, price: "59000.0", size: "0.5" }
const WHAT = "list of open orders"

describe("orders, open: an answer of the wrong shape is an error, never an empty list", () => {
  function good(): Record<string, unknown> {
    const { fake } = accountRig()
    const rows = fake.mainnet.account(ME.lower).addOpenOrder(OPEN_ORDER).openOrdersAnswer(null)
    return rows[0] as Record<string, unknown>
  }

  const wrong: [string, (order: Record<string, unknown>) => unknown][] = [
    ["null", () => null],
    ["an object", () => ({})],
    ["a side the venue does not use", (order) => [{ ...order, side: "X" }]],
    ["a price that is no decimal", (order) => [{ ...order, limitPx: "1e5" }]],
    ["a size that is no decimal", (order) => [{ ...order, sz: "" }]],
    ["an order id that is a text", (order) => [{ ...order, oid: "12" }]],
    ["a time past what a date holds", (order) => [{ ...order, timestamp: 9e15 }]],
    ["a client order id of the wrong shape", (order) => [{ ...order, cloid: "0x12" }]],
    ["no children", (order) => [{ ...order, children: undefined }]],
    ["a child with a wrong side", (order) => [{ ...order, children: [{ ...order, side: "Z" }] }]],
    ["a second row that is no order", (order) => [order, 7]],
  ]

  test.each(wrong)("%s", async (_label, make) => {
    const { fake, call } = accountRig()
    fake.inject("mainnet", "frontendOpenOrders", { json: make(good()) })
    const error = await toolError(call("orders", { address: ME.shown }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(`Hyperliquid answered an unexpected ${WHAT}.`)
  })

  test("a builder dex's answer of the wrong shape is the same error", async () => {
    const { fake, call } = accountRig()
    populateDexs(fake)
    fake.inject("mainnet", "frontendOpenOrders", { json: { orders: [] } })
    const error = await toolError(call("orders", { address: ME.shown, dex: "xyz" }))

    expect(error.message).toBe(`Hyperliquid answered an unexpected ${WHAT}.`)
  })

  test("keys the venue adds, on an order and its children, are ignored", async () => {
    const { fake, orders } = accountRig()
    const order = good()
    fake.inject("mainnet", "frontendOpenOrders", {
      json: [{ ...order, added: { deep: [1] }, children: [{ ...order, added: 1 }] }],
    })
    const result = await orders()

    expect(result.view === "open" && result.orders[0]?.children).toHaveLength(1)
  })
})

describe("orders, open: failures name the network and never the endpoint", () => {
  test("a rate limit is rate_limited, on either network, and the request is not repeated", async () => {
    for (const [network, name] of [
      ["mainnet", "Hyperliquid"],
      ["testnet", "Hyperliquid testnet"],
    ] as const) {
      const { fake, call } = accountRig()
      fake.inject(network, "frontendOpenOrders", { status: 429, headers: { "retry-after": "5" } })
      const error = await toolError(call("orders", { address: ME.shown, network }))

      expect(error.code).toBe("rate_limited")
      expect(error.message).toBe(`${name} is rate limiting calls (retry after 5 s).`)
      expect(fake.requests).toHaveLength(1)
    }
  })

  test("HTTP 500 is upstream_error, whatever it carries", async () => {
    const { fake, call } = accountRig()
    fake.inject("mainnet", "frontendOpenOrders", { status: 500, body: "details of the venue" })
    const error = await toolError(call("orders", { address: ME.shown }))

    expect(error.message).toBe("Hyperliquid answered HTTP 500.")
    for (const leaked of ["api.hyperliquid", "https://", "/info", "details of the venue"]) {
      expect(shown(error)).not.toContain(leaked)
    }
  })

  test("a bad address is refused before any request", async () => {
    const { fake, call } = accountRig()
    const error = await toolError(call("orders", { address: "0x1234" }))

    expect(error.code).toBe("invalid_argument")
    expect(fake.requests).toHaveLength(0)
  })
})
