import { afterEach, describe, expect, test } from "bun:test"
import { cloidOf } from "./order.cloid"
import { cleanOrderRigs, makeOrderRig, openOids, orderArgs, postedAction } from "./order.testing"
import { NOT_PLACED } from "./testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanOrderRigs)

const NOTHING = { filled_size: null, average_price: null, error: null }

describe("an order with legs", () => {
  test("while the order rests its legs wait for it to fill, and every order has the id of its place", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ tp: "110", sl: "90" }))

    const nonce = rig.clock.now
    const cloids = [0, 1, 2].map((place) => cloidOf(OWNER, nonce, place))
    expect(result.outcome).toBe("confirmed")
    expect(result.orders).toMatchObject([
      { leg: "order", cloid: cloids[0], status: "resting", ...NOTHING },
      { leg: "tp", cloid: cloids[1], status: "waiting_for_fill", oid: null, ...NOTHING },
      { leg: "sl", cloid: cloids[2], status: "waiting_for_fill", oid: null, ...NOTHING },
    ])
    expect(new Set(cloids).size).toBe(3)
    const posted = postedAction(rig)
    expect(posted.grouping).toBe("normalTpsl")
    expect(posted.orders.map((order) => order.c)).toEqual(cloids)
    expect(openOids(rig)).toHaveLength(1)
  })

  test("when the order fills at once its legs wait for their triggers and are held as orders of their own", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ price: "101", tp: "110", sl: "90" }))

    expect(result.orders).toMatchObject([
      { leg: "order", status: "filled", filled_size: "1", average_price: "100.25" },
      { leg: "tp", status: "waiting_for_trigger", ...NOTHING },
      { leg: "sl", status: "waiting_for_trigger", ...NOTHING },
    ])
    const open = rig.fake.testnet.account(OWNER).openOrdersAnswer(null) as {
      cloid: string
      reduceOnly: boolean
      isTrigger: boolean
    }[]
    expect(open.map((order) => [order.cloid, order.reduceOnly, order.isTrigger])).toEqual([
      [result.orders[1]?.cloid, true, true],
      [result.orders[2]?.cloid, true, true],
    ])
  })

  test("a market order's legs are placed once it has filled", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ type: "market", price: "101", sl: "90" }))
    expect(result.orders.map((order) => [order.leg, order.status])).toEqual([
      ["order", "filled"],
      ["sl", "waiting_for_trigger"],
    ])
  })

  test("an order the venue refuses takes its legs with it: every order is an error and the call is rejected", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ tif: "ioc", tp: "110" }))
    expect(result.outcome).toBe("rejected")
    expect(result.orders.map((order) => [order.leg, order.status, order.error])).toEqual([
      ["order", "error", "Order could not immediately match against any resting orders."],
      ["tp", "error", NOT_PLACED],
    ])
    expect(result.note).toBe("None of the orders took effect: each came back as an error.")
  })

  test("a leg the venue refuses on its own is an error for that leg, and the order that took effect keeps the call confirmed", async () => {
    const rig = makeOrderRig()
    const json = {
      status: "ok",
      response: { type: "order", data: { statuses: [{ resting: { oid: 77 } }, { error: "Leg refused." }] } },
    }
    rig.fake.testnet.exchange.inject({ json })
    const result = await rig.run(orderArgs({ sl: "90" }))
    expect(result).toMatchObject({ outcome: "confirmed", note: null })
    expect(result.orders).toMatchObject([
      { leg: "order", oid: 77, status: "resting", error: null },
      { leg: "sl", oid: null, status: "error", error: "Leg refused." },
    ])
    expect((await rig.rows())[0]?.outcome).toBe("confirmed")
  })
})

describe("the client order ids", () => {
  test("differ from one order to the next, since the nonce does, and by place within one", async () => {
    const rig = makeOrderRig()
    const first = await rig.run(orderArgs({ tp: "110" }))
    const second = await rig.run(orderArgs({ tp: "110" }))
    const ids = [...first.orders, ...second.orders].map((order) => order.cloid)
    expect(new Set(ids).size).toBe(4)
    const [one, two] = await rig.rows()
    expect(Number(two?.nonce)).toBe(Number(one?.nonce) + 1)
    expect(second.orders[0]?.cloid).toBe(cloidOf(OWNER, Number(two?.nonce), 0))
  })

  test("are not part of what the approval pins, and the same arguments give the same pin at any nonce", async () => {
    const rig = makeOrderRig()
    const before = (await rig.approve(orderArgs({ tp: "110" }))).pin
    rig.clock.now += 5_000
    expect((await rig.approve(orderArgs({ tp: "110" }))).pin).toBe(before)
  })
})
