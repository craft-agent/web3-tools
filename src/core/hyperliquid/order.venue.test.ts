import { afterEach, describe, expect, test } from "bun:test"
import { cloidOf } from "./order.cloid"
import { cleanOrderRigs, makeOrderRig, orderArgs } from "./order.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanOrderRigs)

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  )
}

const orderAnswer = (statuses: unknown[]) => ({ status: "ok", response: { type: "order", data: { statuses } } })

describe("an order the venue refuses as a whole", () => {
  test("an err fails the call with the venue's sentence and the row's id, and the row is rejected", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject({ json: { status: "err", response: "Insufficient margin to place order" } })
    const error = await failure(rig.run(orderArgs()))

    const [row] = await rig.rows()
    expect(error).toMatchObject({
      code: "upstream_error",
      message: "Hyperliquid testnet refused the action: Insufficient margin to place order. Nothing changed.",
      details: { ledger_row: row?.id },
    })
    expect(row).toMatchObject({ outcome: "rejected", kind: "order" })
    expect(rig.posts()).toHaveLength(1)
  })

  test("a 429 is rate_limited, the row is rejected, and nothing is retried", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject({ status: 429, headers: { "retry-after": "4" } })
    const error = await failure(rig.run(orderArgs()))

    expect(error).toMatchObject({ code: "rate_limited", details: { retry_after_s: 4 } })
    expect((error as Error).message).toContain("Hyperliquid testnet")
    expect(await rig.rows()).toMatchObject([{ outcome: "rejected" }])
    expect(rig.posts()).toHaveLength(1)
  })

  test("another 4xx is upstream_error naming the network, and a rejected row does not hold the next order", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject({ status: 422, body: "Failed to deserialize" }, { once: true })
    expect(await failure(rig.run(orderArgs()))).toMatchObject({
      code: "upstream_error",
      message: "Hyperliquid testnet answered HTTP 422.",
    })
    expect((await rig.run(orderArgs())).outcome).toBe("confirmed")
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["rejected", "confirmed"])
    expect(rig.fake.requests.filter((request) => request.type === "orderStatus")).toEqual([])
  })
})

describe("an answer that is not a status for each order", () => {
  test.each([
    ["no statuses", []],
    ["more statuses than orders", [{ resting: { oid: 1 } }, { resting: { oid: 2 } }]],
    ["a status an order never has", ["success"]],
  ])("%s is no answer: the order is looked up once and nothing is posted again", async (_what, statuses) => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject({ json: orderAnswer(statuses) })
    const result = await rig.run(orderArgs())

    expect(result.outcome).toBe("unknown")
    expect(result.orders.map((order) => order.status)).toEqual(["unknown"])
    expect(result.note).toContain("no answer that could be read")
    expect(rig.posts()).toHaveLength(1)
    expect(rig.fake.requests.filter((request) => request.type === "orderStatus")).toHaveLength(1)
  })

  test("one the venue took is found by the lookup, which says what the answer would have", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject({ applied: { json: orderAnswer([]) } })
    const result = await rig.run(orderArgs())

    expect(result).toMatchObject({ outcome: "confirmed", note: null })
    expect(result.orders).toMatchObject([
      { leg: "order", cloid: cloidOf(OWNER, rig.clock.now, 0), status: "open", oid: expect.any(Number) },
    ])
    expect(await rig.rows()).toMatchObject([{ outcome: "confirmed", id: result.ledger_row }])
    expect(rig.posts()).toHaveLength(1)
  })
})
