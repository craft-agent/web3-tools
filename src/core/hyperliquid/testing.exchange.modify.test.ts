import { afterAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { exchangeBodyOf } from "../signer/sign.hyperliquid"
import type { L1Action, OrderLeg } from "./action"
import { FakeVenue, NO_MATCH, PRICE_OFF_TICK, WOULD_CROSS, WOULD_INCREASE } from "./testing"
import { CANNOT_MODIFY } from "./testing.exchange.modify"
import { OWNER, postTo, signedBy, walletOf } from "./write.fixtures"

const wallet = walletOf()
afterAll(() => rmSync(wallet.stateDir, { recursive: true, force: true }))

const OLD_CLOID = "0x0123456789abcdef0123456789abcdef"
const NEW_CLOID = "0xfedcba9876543210fedcba9876543210"
const OID = 1001

/** The new order of a modify: a limit buy of 1 BTC (asset 0, 4 size decimals, a mid of 100.25) at 99 unless `changes` say otherwise. */
function replacement(changes: Partial<OrderLeg> = {}, tif: "Gtc" | "Alo" | "Ioc" = "Gtc"): OrderLeg {
  return {
    asset: 0,
    isBuy: true,
    price: "99",
    size: "1",
    reduceOnly: false,
    type: { limit: tif },
    cloid: NEW_CLOID,
    ...changes,
  }
}

/** The venue's statuses for a modify of the order `oid` into `order`, posted as `main`. */
async function post(fake: FakeVenue, oid: number | string, order: OrderLeg): Promise<unknown[]> {
  const action: L1Action = { type: "batchModify", modifies: [{ oid, order }] }
  const response = await postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now++, { action })))
  const answer = (await response.json()) as {
    status: string
    response: { type: string; data: { statuses: unknown[] } }
  }
  expect(answer.status).toBe("ok")
  expect(answer.response.type).toBe("order")
  return answer.response.data.statuses
}

/** A venue where `main` has a buy of 1 BTC at 100 open, under `OID` and `OLD_CLOID`. */
function venue(): FakeVenue {
  const fake = new FakeVenue()
  fake.testnet
    .account(OWNER)
    .addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", oid: OID, cloid: OLD_CLOID })
  return fake
}

const open = (fake: FakeVenue) =>
  fake.testnet.account(OWNER).openOrdersAnswer(null) as {
    oid: number
    cloid: string | null
    limitPx: string
    sz: string
  }[]

describe("the fake exchange replaces an open order for a batchModify", () => {
  test("the old order leaves the open orders, and the new one rests with a new id and the new client order id", async () => {
    const fake = venue()
    const [status] = (await post(fake, OID, replacement())) as { resting: { oid: number; cloid: string } }[]

    expect(status?.resting).toEqual({ oid: expect.any(Number), cloid: NEW_CLOID })
    expect(status?.resting.oid).not.toBe(OID)
    expect(open(fake)).toMatchObject([{ oid: status?.resting.oid, cloid: NEW_CLOID, limitPx: "99", sz: "1" }])
    expect(fake.testnet.account(OWNER).orderStatusAnswer(OID)).toMatchObject({ order: { status: "canceled" } })
    expect(fake.testnet.account(OWNER).orderStatusAnswer(NEW_CLOID)).toMatchObject({ order: { status: "open" } })
  })

  test("an order named by its client order id is replaced as well", async () => {
    const fake = venue()
    expect(await post(fake, OLD_CLOID, replacement({ size: "2" }))).toMatchObject([{ resting: {} }])
    expect(open(fake)).toMatchObject([{ cloid: NEW_CLOID, sz: "2" }])
  })

  test("orderStatus reports the side, time in force, reduce-only flag and trigger flag of what rests", async () => {
    const fake = venue()
    await post(fake, OID, replacement({ type: { limit: "Alo" } }, "Alo"))
    expect(fake.testnet.account(OWNER).orderStatusAnswer(NEW_CLOID)).toMatchObject({
      order: { order: { side: "B", tif: "Alo", reduceOnly: false, isTrigger: false, orderType: "Limit" } },
    })
  })

  test("a new price that now crosses the mid fills whole, at the mid, and the position changes", async () => {
    const fake = venue()
    expect(await post(fake, OID, replacement({ price: "101" }))).toEqual([
      { filled: { totalSz: "1", avgPx: "100.25", oid: expect.any(Number), cloid: NEW_CLOID } },
    ])
    expect(open(fake)).toEqual([])
    expect(fake.testnet.account(OWNER).positionSize("BTC")).toBe("1")
  })

  test("an id that is not open answers the venue's error for it, and changes nothing", async () => {
    const fake = venue()
    expect(await post(fake, 4242, replacement())).toEqual([{ error: CANNOT_MODIFY }])
    expect(await post(fake, "0x00000000000000000000000000000001", replacement())).toEqual([{ error: CANNOT_MODIFY }])
    expect(open(fake)).toMatchObject([{ oid: OID }])
    await post(fake, OID, replacement({ cloid: "0x22222222222222222222222222222222" }))
    expect(await post(fake, OID, replacement())).toEqual([{ error: CANNOT_MODIFY }])
  })

  test("a new order the venue refuses leaves the old one as it was", async () => {
    const fake = venue()
    expect(await post(fake, OID, replacement({ price: "99.123" }))).toEqual([{ error: PRICE_OFF_TICK }])
    expect(await post(fake, OID, replacement({ price: "101", type: { limit: "Alo" } }, "Alo"))).toEqual([
      { error: WOULD_CROSS },
    ])
    expect(await post(fake, OID, replacement({}, "Ioc"))).toEqual([{ error: NO_MATCH }])
    expect(open(fake)).toMatchObject([{ oid: OID, limitPx: "100", cloid: OLD_CLOID }])
  })

  test("a reduce-only order is held to the position, as it is when it is placed", async () => {
    const fake = venue()
    expect(await post(fake, OID, replacement({ reduceOnly: true }))).toEqual([{ error: WOULD_INCREASE }])
    fake.testnet.account(OWNER).addPosition("BTC", { size: "-2" })
    expect(await post(fake, OID, replacement({ reduceOnly: true }))).toMatchObject([{ resting: {} }])
  })

  test("a spot order is replaced on its own asset id", async () => {
    const fake = venue()
    fake.testnet.addToken({ name: "PURR", index: 1 }).addPair({ base: "PURR", quote: "USDC", index: 107 })
    fake.testnet.account(OWNER).addOpenOrder({ coin: "@107", side: "B", price: "1.4", size: "10", oid: 2001 })
    const spot = { asset: 10107, price: "1.45", size: "10" }
    expect(await post(fake, 2001, replacement(spot))).toMatchObject([{ resting: {} }])
    expect(open(fake).map((order) => order.limitPx)).toEqual(["100", "1.45"])
  })

  test("an action it cannot read is the venue's 422 and uses no nonce", async () => {
    const fake = venue()
    const signed = exchangeBodyOf(
      await signedBy(wallet, fake.now, {
        action: { type: "batchModify", modifies: [{ oid: OID, order: replacement() }] },
      }),
    )
    const body = { ...signed, action: { ...signed.action, modifies: [{ oid: OID, order: { a: "zero" } }] } }
    expect((await postTo(fake, "testnet", body)).status).toBe(422)
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([])
  })
})
