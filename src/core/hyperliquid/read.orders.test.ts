import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME, OTHER, accountRig, populateDexs } from "./read.account.fixtures"
import { ORDERS_DEFAULT_LIMIT, ORDERS_MAX_LIMIT, MAX_CHILDREN } from "./read.orders.schema"
import { FAKE_NOW, type FakeOrderInput } from "./testing"

const CLOID = `0x${"ab".repeat(16)}`
const PLACED = "2026-06-15T12:34:56Z"

const OPEN_ORDER: FakeOrderInput = {
  coin: "BTC",
  side: "B",
  price: "59000.0",
  size: "0.5",
  origSize: "1.0",
  cloid: CLOID,
}

const STOP_ORDER: FakeOrderInput = {
  coin: "ETH",
  side: "A",
  price: "2990.0",
  size: "2.0",
  type: "Stop Limit",
  tif: null,
  reduceOnly: true,
  trigger: { price: "3000.0", condition: "Price above 3000", positionTpsl: true },
  children: [
    { coin: "ETH", side: "B", price: "2000.0", size: "2.0", type: "Take Profit Limit", trigger: { price: "2000.0" } },
  ],
}

describe("orders, open", () => {
  test("lists the own dex's open orders with the spot orders, a trigger order and its children", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet
      .account(ME.lower)
      .addOpenOrder(OPEN_ORDER)
      .addOpenOrder({ coin: "@107", side: "A", price: "31.5", size: "10.0", tif: "Alo" })
      .addOpenOrder(STOP_ORDER)
    const result = await orders()

    expect(result).toMatchObject({
      network: "mainnet",
      address: ME.shown,
      view: "open",
      dex: { index: 0, name: null },
      orders_omitted: 0,
    })
    if (result.view !== "open") throw new Error("Expected the open orders.")
    const [limit, spot, stop] = result.orders
    expect(limit).toEqual({
      coin: "BTC",
      side: "buy",
      type: "Limit",
      tif: "Gtc",
      price: "59000.0",
      size: "0.5",
      original_size: "1.0",
      reduce_only: false,
      trigger: null,
      oid: 1000,
      cloid: CLOID,
      time: PLACED,
      children: [],
      children_omitted: 0,
    })
    expect(spot).toMatchObject({ coin: "@107", side: "sell", tif: "Alo", cloid: null, trigger: null })
    expect(stop).toMatchObject({
      coin: "ETH",
      type: "Stop Limit",
      tif: null,
      reduce_only: true,
      trigger: { price: "3000.0", condition: "Price above 3000", position_tpsl: true },
      oid: 1002,
    })
    expect(stop?.children).toHaveLength(1)
    expect(stop?.children[0]).toMatchObject({
      side: "buy",
      type: "Take Profit Limit",
      oid: 1003,
      trigger: { price: "2000.0", position_tpsl: false },
    })
  })

  test("a request for the own dex is one request, with the address in lower case and no dex", async () => {
    const { fake, orders } = accountRig()
    await orders({ address: ME.lower })

    expect(fake.requests.map((request) => request.body)).toEqual([{ type: "frontendOpenOrders", user: ME.lower }])
  })

  test("says in a sentence that the builder dexs' open orders are not in the read and that `dex` names one", async () => {
    const { fake, orders } = accountRig()
    populateDexs(fake)
    const result = await orders()

    expect(result.view === "open" && result.dexs_not_read).toContain("Builder dexs' open orders are not in this read")
    expect(result.view === "open" && result.dexs_not_read).toContain("`dex`")
  })

  test("reads a builder dex's open orders, found in perpDexs first, without the own dex's or the spot orders", async () => {
    const { fake, orders } = accountRig()
    populateDexs(fake)
    fake.mainnet
      .account(ME.lower)
      .addOpenOrder(OPEN_ORDER)
      .addOpenOrder({ coin: "xyz:GOLD", side: "B", price: "2400.0", size: "1.0" })
      .addOpenOrder({ coin: "abc:OIL", side: "A", price: "80.0", size: "3.0" })
    const result = await orders({ dex: "xyz" })

    expect(fake.requests.map((request) => request.body)).toEqual([
      { type: "perpDexs" },
      { type: "frontendOpenOrders", user: ME.lower, dex: "xyz" },
    ])
    if (result.view !== "open") throw new Error("Expected the open orders.")
    expect(result.dex).toEqual({ index: 1, name: "xyz" })
    expect(result.orders.map((order) => order.coin)).toEqual(["xyz:GOLD"])
    expect(result.dexs_not_read).toContain("The venue's own dex's open orders")
    expect(result.dexs_not_read).toContain("spot orders")
  })

  test("an unknown dex is not_found, as for markets, and its orders are never asked", async () => {
    const { fake, call } = accountRig()
    populateDexs(fake)
    const error = await toolError(call("orders", { address: ME.shown, dex: "XYZ" }))
    const markets = await toolError(call("markets", { dex: "XYZ" }))

    expect(error.code).toBe("not_found")
    expect(error.message).toBe(markets.message)
    expect(fake.requests.filter((request) => request.type === "frontendOpenOrders")).toHaveLength(0)
  })

  test("an address the venue has never seen, and an agent wallet's, have no open orders and no error", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet.account(OTHER.lower).setRole("agent", { user: ME.lower })

    for (const address of [ME.shown, OTHER.shown]) {
      expect(await orders({ address })).toMatchObject({ view: "open", orders: [], orders_omitted: 0 })
    }
  })

  test("lists at most the default of 50 in the venue's order and counts the rest", async () => {
    const { fake, orders } = accountRig()
    for (let index = 0; index < ORDERS_DEFAULT_LIMIT + 5; index++) {
      fake.mainnet.account(ME.lower).addOpenOrder({ ...OPEN_ORDER, cloid: null, oid: 5000 + index })
    }
    const result = await orders()

    if (result.view !== "open") throw new Error("Expected the open orders.")
    expect(result.orders).toHaveLength(ORDERS_DEFAULT_LIMIT)
    expect(result.orders[0]?.oid).toBe(5000)
    expect(result.orders_omitted).toBe(5)
  })

  test("`limit` cuts the list to it, up to 200, and exactly the limit leaves nothing out", async () => {
    const { fake, orders } = accountRig()
    for (let index = 0; index < ORDERS_MAX_LIMIT + 3; index++) {
      fake.mainnet.account(ME.lower).addOpenOrder({ ...OPEN_ORDER, cloid: null, oid: 5000 + index })
    }
    const few = await orders({ limit: 3 })
    const most = await orders({ limit: ORDERS_MAX_LIMIT })
    const two = accountRig()
    two.fake.mainnet
      .account(ME.lower)
      .addOpenOrder(OPEN_ORDER)
      .addOpenOrder({ ...OPEN_ORDER, cloid: null })

    expect(few).toMatchObject({ orders_omitted: ORDERS_MAX_LIMIT })
    expect(most).toMatchObject({ orders_omitted: 3 })
    expect(most.view === "open" && most.orders).toHaveLength(ORDERS_MAX_LIMIT)
    expect(await two.orders({ limit: 2 })).toMatchObject({ orders_omitted: 0 })
  })

  test("lists at most 10 child orders of an order and counts the rest", async () => {
    const { fake, orders } = accountRig()
    const children = Array.from({ length: MAX_CHILDREN + 2 }, (_, index) => ({
      coin: "ETH",
      side: "B" as const,
      price: "1.0",
      size: "1.0",
      oid: 9000 + index,
    }))
    fake.mainnet.account(ME.lower).addOpenOrder({ ...STOP_ORDER, children })
    const result = await orders()

    if (result.view !== "open") throw new Error("Expected the open orders.")
    expect(result.orders[0]?.children).toHaveLength(MAX_CHILDREN)
    expect(result.orders[0]?.children_omitted).toBe(2)
    expect(result.orders[0]?.children[0]?.oid).toBe(9000)
  })

  test("an order that is not a trigger order has no trigger, and a type longer than the text cap is cut", async () => {
    const { fake, orders } = accountRig()
    fake.mainnet.account(ME.lower).addOpenOrder({ ...OPEN_ORDER, type: "t".repeat(300), cloid: null, time: FAKE_NOW })
    const result = await orders()

    if (result.view !== "open") throw new Error("Expected the open orders.")
    expect(result.orders[0]?.trigger).toBeNull()
    expect(result.orders[0]?.type).toHaveLength(200)
  })

  test("a read of testnet asks nothing of mainnet", async () => {
    const { fake, orders } = accountRig()
    fake.testnet.account(ME.lower).addOpenOrder(OPEN_ORDER)
    const result = await orders({ network: "testnet" })

    expect(fake.requests.some((request) => request.network === "mainnet")).toBe(false)
    expect(result).toMatchObject({ network: "testnet" })
    expect(result.view === "open" && result.orders).toHaveLength(1)
  })
})
