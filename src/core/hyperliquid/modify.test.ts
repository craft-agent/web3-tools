import { afterEach, describe, expect, test } from "bun:test"
import { holdsKeyMaterial } from "../signer/testing"
import { isoTimeMs } from "../time"
import {
  CLOID_1,
  OID_1,
  OID_GOLD,
  OID_REDUCE,
  OID_SPOT,
  cleanModifyRigs,
  makeModifyRig,
  modifyArgs,
  type ModifyRig,
} from "./modify.testing"
import { cloidOf } from "./order.cloid"
import { NO_MATCH, WOULD_CROSS } from "./testing"
import { CANNOT_MODIFY } from "./testing.exchange.modify"
import { ACTION_VALIDITY_MS } from "./write.driver"
import { OWNER } from "./write.fixtures"

afterEach(cleanModifyRigs)

const NOTHING = { filled_size: null, average_price: null, error: null }

type Open = { oid: number; cloid: string | null; limitPx: string; sz: string; reduceOnly: boolean; tif: string }
const openOrders = (rig: ModifyRig) => rig.fake.testnet.account(OWNER).openOrdersAnswer(null) as Open[]

describe("modifying an order", () => {
  test("a modify moves the order: the old id is gone, the new one rests with the new client order id, and the result names both", async () => {
    const rig = makeModifyRig()
    const result = await rig.run(modifyArgs({ price: "99.5", size: "2" }))

    const [row] = await rig.rows()
    const cloid = cloidOf(OWNER, rig.clock.now, 0)
    const moved = openOrders(rig).find((order) => order.cloid === cloid)
    expect(result).toEqual({
      network: "testnet",
      account: OWNER,
      coin: "BTC",
      side: "buy",
      hash: row!.hash,
      ledger_row: row!.id,
      replaced: { oid: OID_1, cloid: null },
      outcome: "confirmed",
      orders: [{ leg: "order", cloid, oid: moved!.oid, status: "resting", ...NOTHING }],
      expires_at: isoTimeMs(rig.clock.now + ACTION_VALIDITY_MS),
      note: null,
    })
    expect(moved).toMatchObject({ limitPx: "99.5", sz: "2", reduceOnly: false, tif: "Gtc" })
    expect(moved?.oid).not.toBe(OID_1)
    expect(openOrders(rig).some((order) => order.oid === OID_1 || order.cloid === CLOID_1)).toBe(false)
    expect(row).toMatchObject({ kind: "modify", recipient: "BTC", amount: "20000", outcome: "confirmed" })
    expect(rig.posts()).toHaveLength(1)
  })

  test("by client order id the result says so, and the order the others rest beside is untouched", async () => {
    const rig = makeModifyRig()
    const result = await rig.run(modifyArgs({ oid: undefined, cloid: CLOID_1 }))
    expect(result.replaced).toEqual({ oid: null, cloid: CLOID_1 })
    expect(openOrders(rig).filter((order) => order.limitPx === "200")).toHaveLength(1)
  })

  test("a modify of a reduce-only order keeps it reduce-only, and of a post-only order post-only", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.account(OWNER).addPosition("BTC", { size: "2" })
    const reduce = await rig.run(modifyArgs({ oid: OID_REDUCE, price: "160", size: "0.5" }))
    expect(reduce.outcome).toBe("confirmed")
    expect(openOrders(rig).find((order) => order.limitPx === "160")).toMatchObject({ reduceOnly: true })
    const crossing = await rig.run(modifyArgs({ oid: 1002, price: "100", size: "1" }))
    expect(crossing).toMatchObject({ outcome: "rejected", orders: [{ status: "error", error: WOULD_CROSS }] })
    expect(openOrders(rig).find((order) => order.oid === 1002)).toMatchObject({ limitPx: "200" })
  })

  test("a builder dex's perp and a spot pair are modified on their own markets", async () => {
    const rig = makeModifyRig()
    expect((await rig.run(modifyArgs({ coin: "xyz:GOLD", oid: OID_GOLD, price: "98" }))).coin).toBe("xyz:GOLD")
    const spot = await rig.run(modifyArgs({ coin: "@107", oid: OID_SPOT, price: "1.45", size: "10" }))
    expect(spot).toMatchObject({ coin: "@107", outcome: "confirmed", orders: [{ status: "resting" }] })
    expect(openOrders(rig).some((order) => order.limitPx === "1.45")).toBe(true)
  })

  test("a new price that now crosses the mid fills: the order is filled and the position changes", async () => {
    const rig = makeModifyRig()
    const result = await rig.run(modifyArgs({ price: "101" }))
    expect(result.orders).toMatchObject([{ status: "filled", filled_size: "1", average_price: "100.25" }])
    expect(rig.fake.testnet.account(OWNER).positionSize("BTC")).toBe("1")
    expect(openOrders(rig).some((order) => order.oid === OID_1)).toBe(false)
  })
})

describe("what the venue says of a modify", () => {
  test("its error for the new order is a result, returned as rejected, and the old order stays", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet
      .account(OWNER)
      .addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", oid: 3010, tif: "Ioc" })
    const result = await rig.run(modifyArgs({ oid: 3010, price: "99" }))
    expect(result).toMatchObject({ outcome: "rejected", orders: [{ status: "error", error: NO_MATCH, oid: null }] })
    expect(result.note).toBe("None of the orders took effect: each came back as an error.")
    expect((await rig.rows())[0]?.outcome).toBe("rejected")
    expect(openOrders(rig).some((order) => order.oid === 3010)).toBe(true)
  })

  test("an order that was not open when the venue got the modify is its error, which the venue words", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.exchange.inject({
      json: { status: "ok", response: { type: "order", data: { statuses: [{ error: CANNOT_MODIFY }] } } },
    })
    expect(await rig.run(modifyArgs())).toMatchObject({
      outcome: "rejected",
      orders: [{ status: "error", error: CANNOT_MODIFY }],
    })
  })

  test("an err fails the call with the venue's sentence, and the row is rejected", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.exchange.inject({ json: { status: "err", response: "Insufficient margin to place order" } })
    await expect(rig.run(modifyArgs())).rejects.toMatchObject({
      code: "upstream_error",
      message: "Hyperliquid testnet refused the action: Insufficient margin to place order. Nothing changed.",
    })
    expect(await rig.rows()).toMatchObject([{ kind: "modify", outcome: "rejected" }])
  })

  test("a bare ok is no status: the new client order id is looked up once, and what it finds is reported", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.exchange.inject({ applied: { json: { status: "ok", response: { type: "default" } } } })
    const result = await rig.run(modifyArgs())
    expect(result).toMatchObject({ outcome: "confirmed", note: null })
    expect(result.orders).toMatchObject([
      { leg: "order", cloid: cloidOf(OWNER, rig.clock.now, 0), status: "open", oid: expect.any(Number) },
    ])
    expect(rig.fake.requests.filter((request) => request.type === "orderStatus").length).toBeGreaterThan(0)
    expect(rig.posts()).toHaveLength(1)
  })
})

describe("what a modify leaves behind", () => {
  test("it asks the person where the harness has not: an administrative write is confirmed by the hook", async () => {
    const rig = makeModifyRig()
    const asked: string[] = []
    rig.ctx = {
      ...rig.ctx,
      confirm: async ({ message }) => {
        asked.push(message)
        return false
      },
    }
    await expect(rig.run(modifyArgs())).rejects.toMatchObject({ code: "declined" })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain("Modify the order 1001 on BTC on Hyperliquid testnet to 1 at 99 or better")
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("no result or ledger row holds a key, and none holds the signature that was posted", async () => {
    const rig = makeModifyRig()
    const result = await rig.run(modifyArgs())
    const { signature } = rig.posts()[0]!.body as { signature: { r: string; s: string } }
    const shown = JSON.stringify([result, await rig.rows()])
    expect(holdsKeyMaterial(result)).toBe(false)
    for (const secret of [signature.r, signature.s]) expect(shown).not.toContain(secret)
  })
})
