import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME, accountRig } from "./read.account.fixtures"
import { ORDERS_DEFAULT_LIMIT } from "./read.orders.schema"
import type { OrdersResult } from "./read.orders.schema"
import { FAKE_HISTORY_CAP, FAKE_NOW, type FakeOrderInput } from "./testing"

const BUY: FakeOrderInput = { coin: "BTC", side: "B", price: "60000.0", size: "0.1" }
const HOUR = 3_600_000

function history(result: OrdersResult) {
  if (result.view !== "history") throw new Error("Expected the order history.")
  return result
}

describe("orders, history", () => {
  test("lists the orders with their statuses and the times of those, newest first as the venue gives them", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet
      .account(ME.lower)
      .addHistoricalOrder({ ...BUY, oid: 1 }, "canceled", FAKE_NOW - 3 * HOUR)
      .addHistoricalOrder({ ...BUY, oid: 2 }, "filled", FAKE_NOW - HOUR)
      .addHistoricalOrder({ ...BUY, oid: 3, trigger: { price: "59000.0" } }, "triggered", FAKE_NOW - 2 * HOUR)
    const result = history(await orders({ history: true }))

    expect(result).toMatchObject({ network: "mainnet", address: ME.shown, view: "history", orders_omitted: 0 })
    expect(result.venue_cap_reached).toBe(false)
    expect(result.orders.map((order) => [order.oid, order.status, order.status_time])).toEqual([
      [2, "filled", "2026-06-15T11:34:56Z"],
      [3, "triggered", "2026-06-15T10:34:56Z"],
      [1, "canceled", "2026-06-15T09:34:56Z"],
    ])
    expect(result.orders[1]).toMatchObject({ coin: "BTC", side: "buy", trigger: { price: "59000.0" } })
  })

  test("an order that went through two statuses is two rows, newest status first, neither merged nor deduplicated", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet
      .account(ME.lower)
      .addHistoricalOrder({ ...BUY, oid: 41 }, "open", FAKE_NOW - 2 * HOUR)
      .addHistoricalOrder({ ...BUY, oid: 41 }, "canceled", FAKE_NOW - HOUR)
      .addHistoricalOrder({ ...BUY, oid: 42 }, "filled", FAKE_NOW - 3 * HOUR)
    const result = history(await orders({ history: true }))

    expect(result.orders.map((order) => [order.oid, order.status])).toEqual([
      [41, "canceled"],
      [41, "open"],
      [42, "filled"],
    ])
    expect(result.orders_omitted).toBe(0)
    const limited = history(await orders({ history: true, limit: 1 }))
    expect(limited.orders.map((order) => order.status)).toEqual(["canceled"])
    expect(limited.orders_omitted).toBe(2)
  })

  test("keeps the order the venue gave, and does not sort it", async () => {
    const { fake, orders } = accountRig()
    const [row] = fake.mainnet.account(ME.lower).addHistoricalOrder(BUY).historyAnswer() as object[]
    fake.inject("mainnet", "historicalOrders", {
      json: [1000, 2000, 3000].map((statusTimestamp) => ({ ...row, statusTimestamp })),
    })
    const result = history(await orders({ history: true }))

    expect(result.orders.map((order) => order.status_time)).toEqual([
      "1970-01-01T00:00:01Z",
      "1970-01-01T00:00:02Z",
      "1970-01-01T00:00:03Z",
    ])
  })

  test("lists at most the default of 50 and counts the rest, `limit` changes it", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet.account(ME.lower).generateHistory(120)
    const standard = history(await orders({ history: true }))
    const five = history(await orders({ history: true, limit: 5 }))
    const all = history(await orders({ history: true, limit: 200 }))

    expect(standard.orders).toHaveLength(ORDERS_DEFAULT_LIMIT)
    expect(standard.orders_omitted).toBe(120 - ORDERS_DEFAULT_LIMIT)
    expect(five.orders.map((order) => order.status_time)).toEqual(
      standard.orders.slice(0, 5).map((order) => order.status_time),
    )
    expect(five.orders_omitted).toBe(115)
    expect(all.orders).toHaveLength(120)
    expect(all.orders_omitted).toBe(0)
  })

  test("says when the venue returned its 2000 newest: older orders exist that no read sees", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet.account(ME.lower).generateHistory(FAKE_HISTORY_CAP + 5)
    const result = history(await orders({ history: true }))

    expect(result.venue_cap_reached).toBe(true)
    expect(result.orders_omitted).toBe(FAKE_HISTORY_CAP - ORDERS_DEFAULT_LIMIT)
    expect(result.orders[0]?.status_time).toBe("2026-06-15T12:34:56Z")
  })

  test("fewer than 2000 rows do not reach the cap, and exactly 2000 do", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet.account(ME.lower).generateHistory(FAKE_HISTORY_CAP - 1)
    expect(history(await orders({ history: true })).venue_cap_reached).toBe(false)

    fake.mainnet.account(ME.lower).generateHistory(1)
    expect(history(await orders({ history: true })).venue_cap_reached).toBe(true)
  })

  test("an address with no history has none, and says no cap was reached", async () => {
    const { orders } = accountRig()

    expect(await orders({ history: true })).toMatchObject({ orders: [], orders_omitted: 0, venue_cap_reached: false })
  })

  test("asks once for the address in lower case, with no dex", async () => {
    const { fake, orders } = accountRig()
    await orders({ history: true })

    expect(fake.requests.map((request) => request.body)).toEqual([{ type: "historicalOrders", user: ME.lower }])
  })

  test("status words the venue invents are returned as they are", async () => {
    const { fake, orders } = accountRig()
    const held = fake.mainnet.account(ME.lower)
    for (const status of ["badAloPxRejected", "perpMarginRejected", "marginCanceled", "somethingNew"]) {
      held.addHistoricalOrder(BUY, status)
    }
    const result = history(await orders({ history: true }))

    expect(result.orders.map((order) => order.status).sort()).toEqual([
      "badAloPxRejected",
      "marginCanceled",
      "perpMarginRejected",
      "somethingNew",
    ])
  })

  test("a row of the wrong shape is an error, never a shorter history", async () => {
    const { fake, call } = accountRig()
    fake.mainnet.account(ME.lower).addHistoricalOrder(BUY)
    const good = fake.mainnet.account(ME.lower).historyAnswer() as { order: Record<string, unknown> }[]
    const bad = [
      [{ ...good[0], status: 1 }],
      [{ ...good[0], order: { ...good[0]!.order, side: "X" } }],
      [{ ...good[0], order: { ...good[0]!.order, limitPx: "NaN" } }],
      [{ ...good[0], order: { ...good[0]!.order, oid: "12" } }],
      [{ ...good[0], order: { ...good[0]!.order, cloid: "0x12" } }],
      [{ ...good[0], statusTimestamp: -1 }],
      [good[0], {}],
      {},
      null,
    ]

    for (const json of bad) {
      fake.inject("mainnet", "historicalOrders", { json })
      const error = await toolError(call("orders", { address: ME.shown, history: true }))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Hyperliquid answered an unexpected list of historical orders.")
    }
  })

  test("a rate limit is rate_limited naming the network, and the request is not repeated", async () => {
    const { fake, call } = accountRig()
    fake.inject("testnet", "historicalOrders", { status: 429, headers: { "retry-after": "3" } })
    const error = await toolError(call("orders", { address: ME.shown, history: true, network: "testnet" }))

    expect(error.code).toBe("rate_limited")
    expect(error.message).toBe("Hyperliquid testnet is rate limiting calls (retry after 3 s).")
    expect(fake.requests).toHaveLength(1)
  })
})
