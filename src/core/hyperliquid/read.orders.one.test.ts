import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME, OTHER, accountRig } from "./read.account.fixtures"
import type { OrdersResult } from "./read.orders.schema"
import { FAKE_NOW, type FakeOrderInput } from "./testing"

const CLOID = `0x${"ab".repeat(16)}`
const SELL: FakeOrderInput = { coin: "ETH", side: "A", price: "3000.0", size: "1.0", oid: 777, cloid: CLOID }

function found(result: OrdersResult) {
  if (result.view !== "order" || !result.found) throw new Error("Expected a found order.")
  return result
}

describe("orders, one order", () => {
  test("finds an open order by its id, with its status open and the time it was placed", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet.account(ME.lower).addOpenOrder(SELL)
    const result = found(await orders({ order: "777" }))

    expect(result).toMatchObject({ network: "mainnet", address: ME.shown, view: "order", found: true })
    expect(result.status).toBe("open")
    expect(result.status_time).toBe("2026-06-15T12:34:56Z")
    expect(result.order).toMatchObject({ coin: "ETH", side: "sell", oid: 777, cloid: CLOID, trigger: null })
    expect(result.order).not.toHaveProperty("status")
  })

  test("finds a filled order by its id and by its client order id in either case, with the time of its status", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet
      .account(ME.lower)
      .addHistoricalOrder({ ...SELL, time: FAKE_NOW - 60_000 }, "filled", Date.UTC(2026, 5, 15, 12, 0, 0))
    const byId = found(await orders({ order: "777" }))

    for (const order of [CLOID, CLOID.toUpperCase().replace("0X", "0x")]) {
      expect(found(await orders({ order }))).toEqual(byId)
    }
    expect(byId.status).toBe("filled")
    expect(byId.status_time).toBe("2026-06-15T12:00:00Z")
    expect(byId.order.time).toBe("2026-06-15T12:33:56Z")
  })

  test("sends the order id as a number and the client order id in lower case", async () => {
    const { fake, orders } = accountRig()
    await orders({ order: "777" })
    await orders({ order: CLOID.toUpperCase().replace("0X", "0x") })

    expect(fake.requests.map((request) => request.body)).toEqual([
      { type: "orderStatus", user: ME.lower, oid: 777 },
      { type: "orderStatus", user: ME.lower, oid: CLOID },
    ])
  })

  test("an order the venue does not know is found: false with a note, for an id and a client order id", async () => {
    const { orders } = accountRig()

    for (const order of ["999", CLOID]) {
      const result = await orders({ order })
      expect(result).toMatchObject({ view: "order", found: false })
      expect(result).not.toHaveProperty("order")
      const note = result.view === "order" && !result.found ? result.note : ""
      expect(note).toContain("knows no such order for this address now")
    }
  })

  test("the note does not say the order never existed: it may be one never had, no longer kept, or of another account", async () => {
    const { orders } = accountRig()
    const result = await orders({ order: "999" })
    const note = result.view === "order" && !result.found ? result.note : ""

    expect(note).toContain("one it never had")
    expect(note).toContain("no longer keeps")
    expect(note).toContain("drops ended orders after a while")
    expect(note).toContain("another account")
    expect(note).toContain("agent wallet's address")
    expect(note).not.toMatch(/never existed|does not exist|no such order exists/)
  })

  test("an agent wallet's address and another account's answer as one the venue does not know", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet.account(ME.lower).addOpenOrder(SELL)
    fake.mainnet.account(OTHER.lower).setRole("agent", { user: ME.lower })

    expect(await orders({ address: OTHER.shown, order: "777" })).toMatchObject({ found: false })
    expect(await orders({ address: ME.shown, order: "777" })).toMatchObject({ found: true })
  })

  test("the largest whole number JSON carries exactly is accepted", async () => {
    const { fake, orders } = accountRig()
    await orders({ order: String(Number.MAX_SAFE_INTEGER) })

    expect(fake.requests[0]?.body).toMatchObject({ oid: Number.MAX_SAFE_INTEGER })
  })

  test("an order answered for another id or another client order id is unexpected", async () => {
    const { fake, call } = accountRig()
    fake.mainnet.account(ME.lower).addOpenOrder(SELL)
    const other = fake.mainnet.account(ME.lower).orderStatusAnswer(777)

    for (const order of ["778", `0x${"cd".repeat(16)}`]) {
      fake.inject("mainnet", "orderStatus", { json: other })
      const error = await toolError(call("orders", { address: ME.shown, order }))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Hyperliquid answered an unexpected order status.")
    }
  })

  test("a status of the wrong shape is unexpected, never a not found", async () => {
    const wrong = [
      {},
      null,
      [],
      { status: "order" },
      { status: "order", order: { status: "open" } },
      { status: "x" },
      "unknownOid",
    ]

    for (const json of wrong) {
      const { fake, call } = accountRig()
      fake.inject("mainnet", "orderStatus", { json })
      const error = await toolError(call("orders", { address: ME.shown, order: "5" }))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Hyperliquid answered an unexpected order status.")
    }
  })

  test("a status word of the venue's own is returned as it is, and cut when long", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet
      .account(ME.lower)
      .addHistoricalOrder(SELL, "perpMarginRejected")
      .addHistoricalOrder({ ...SELL, oid: 5, cloid: null }, "s".repeat(300))

    expect(found(await orders({ order: "777" })).status).toBe("perpMarginRejected")
    expect(found(await orders({ order: "5" })).status).toHaveLength(200)
  })
})

describe("orders, a malformed order is refused before any request", () => {
  const malformed = [
    "abc",
    "12.5",
    "-1",
    "1e3",
    " 12",
    "12 ",
    "0x12",
    `0x${"a".repeat(31)}`,
    `0x${"a".repeat(33)}`,
    `0x${"g".repeat(32)}`,
    `${"a".repeat(32)}`,
    String(Number.MAX_SAFE_INTEGER + 2),
    "99999999999999999999",
    "٣",
  ]

  test.each(malformed)("%s", async (order) => {
    const { fake, call } = accountRig()
    const error = await toolError(call("orders", { address: ME.shown, order }))

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain("`order`")
    expect(fake.requests).toHaveLength(0)
  })
})
