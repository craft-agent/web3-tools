import { afterAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { exchangeBodyOf } from "../signer/sign.hyperliquid"
import type { L1Action, OrderLeg } from "./action"
import {
  BELOW_MINIMUM_VALUE,
  FakeVenue,
  NO_MATCH,
  NOT_PLACED,
  PRICE_OFF_TICK,
  SIZE_OFF_STEP,
  UNKNOWN_ASSET,
  WOULD_CROSS,
} from "./testing"
import { OWNER, postTo, signedBy, walletOf } from "./write.fixtures"

const wallet = walletOf()
afterAll(() => rmSync(wallet.stateDir, { recursive: true, force: true }))

const CLOID = "0x0123456789abcdef0123456789abcdef"
const CLOID_2 = "0xfedcba9876543210fedcba9876543210"

/** A limit order on BTC (asset 0, 4 size decimals, a mid of 100.25) unless `changes` say otherwise. */
function limit(changes: Partial<OrderLeg> = {}, tif: "Gtc" | "Alo" | "Ioc" = "Gtc"): OrderLeg {
  return { asset: 0, isBuy: true, price: "100", size: "1", reduceOnly: false, type: { limit: tif }, ...changes }
}

const stop = (isBuy: boolean, trigger: string, kind: "tp" | "sl", cloid?: string): OrderLeg => ({
  asset: 0,
  isBuy,
  price: trigger,
  size: "1",
  reduceOnly: true,
  type: { trigger: { price: trigger, kind } },
  ...(cloid && { cloid }),
})

/** The venue's statuses for an order action of `orders`, posted as `main`. */
async function post(fake: FakeVenue, orders: OrderLeg[], grouping: "na" | "normalTpsl" = "na"): Promise<unknown[]> {
  const action: L1Action = { type: "order", orders, grouping }
  const response = await postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now++, { action })))
  const answer = (await response.json()) as { status: string; response: { data: { statuses: unknown[] } } }
  expect(answer.status).toBe("ok")
  return answer.response.data.statuses
}

function venue(): FakeVenue {
  const fake = new FakeVenue()
  fake.testnet.account(OWNER)
  return fake
}

describe("the fake exchange refuses what the venue refuses, as the order's own status", () => {
  test.each([
    ["a price off the tick", limit({ price: "100.123" }), PRICE_OFF_TICK],
    ["a price with six significant figures", limit({ price: "1234.56" }), PRICE_OFF_TICK],
    ["a size with too many decimals", limit({ size: "1.00001" }), SIZE_OFF_STEP],
    ["an order worth under 10", limit({ size: "0.05" }), BELOW_MINIMUM_VALUE],
    ["an asset it does not list", limit({ asset: 77 }), UNKNOWN_ASSET],
    ["an immediate-or-cancel order that does not cross", limit({}, "Ioc"), NO_MATCH],
    ["a post-only order that crosses", limit({ price: "101" }, "Alo"), WOULD_CROSS],
  ])("%s", async (_what, order, sentence) => {
    const fake = venue()
    expect(await post(fake, [order])).toEqual([{ error: sentence }])
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toEqual([])
    expect(fake.testnet.exchange.nonces(OWNER)).toHaveLength(1)
  })

  test("a whole price needs no figures counted, and a reduce-only order is not held to the minimum value", async () => {
    const fake = venue()
    expect(await post(fake, [limit({ price: "123456", isBuy: false, size: "0.001" })])).toEqual([
      { resting: expect.objectContaining({ oid: expect.any(Number) }) },
    ])
    fake.testnet.account(OWNER).addPosition("BTC", { size: "-1" })
    expect(await post(fake, [limit({ size: "0.05", reduceOnly: true })])).toEqual([
      { resting: expect.objectContaining({ oid: expect.any(Number) }) },
    ])
  })

  test("an order that is refused takes its legs with it", async () => {
    const fake = venue()
    const statuses = await post(fake, [limit({ price: "100.123" }), stop(false, "110", "tp")], "normalTpsl")
    expect(statuses).toEqual([{ error: PRICE_OFF_TICK }, { error: NOT_PLACED }])
  })
})

describe("the fake exchange places the orders it accepts", () => {
  test("a limit order that does not cross rests with its client id, and orderStatus finds it by that id", async () => {
    const fake = venue()
    const [status] = (await post(fake, [limit({ cloid: CLOID })])) as { resting: { oid: number; cloid: string } }[]
    expect(status?.resting).toEqual({ oid: expect.any(Number), cloid: CLOID })
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toMatchObject([
      { oid: status?.resting.oid, cloid: CLOID },
    ])
    expect(fake.testnet.account(OWNER).orderStatusAnswer(CLOID)).toMatchObject({
      status: "order",
      order: { status: "open" },
    })
  })

  test("one that crosses fills whole at the mid, changes the position, and orderStatus finds it filled", async () => {
    const fake = venue()
    const [status] = await post(fake, [limit({ price: "101", size: "2", cloid: CLOID })])
    expect(status).toEqual({ filled: { totalSz: "2", avgPx: "100.25", oid: expect.any(Number), cloid: CLOID } })
    await post(fake, [limit({ price: "99", isBuy: false, size: "0.5" })])
    const { assetPositions } = fake.testnet.account(OWNER).perpAnswer(null, fake.now) as {
      assetPositions: { position: { coin: string; szi: string } }[]
    }
    expect(assetPositions.map(({ position }) => [position.coin, position.szi])).toEqual([["BTC", "1.5"]])
    expect(fake.testnet.account(OWNER).orderStatusAnswer(CLOID)).toMatchObject({ order: { status: "filled" } })
  })

  test("the mid is the one a test sets, and an immediate-or-cancel order takes it", async () => {
    const fake = venue()
    fake.testnet.market.setPrices("BTC", { midPx: "90" })
    expect(await post(fake, [limit({ price: "91", size: "1" }, "Ioc")])).toMatchObject([{ filled: { avgPx: "90" } }])
  })

  test("legs wait for the fill while the order rests, and for their trigger once it filled", async () => {
    const fake = venue()
    const legs = [stop(false, "110", "tp", CLOID), stop(false, "90", "sl", CLOID_2)]
    expect(await post(fake, [limit(), ...legs], "normalTpsl")).toMatchObject([
      { resting: {} },
      "waitingForFill",
      "waitingForFill",
    ])
    expect(fake.testnet.account(OWNER).orderStatusAnswer(CLOID)).toEqual({ status: "unknownOid" })

    const filled = await post(fake, [limit({ price: "101" }), ...legs], "normalTpsl")
    expect(filled).toMatchObject([{ filled: {} }, "waitingForTrigger", "waitingForTrigger"])
    expect(fake.testnet.account(OWNER).orderStatusAnswer(CLOID)).toMatchObject({ order: { status: "open" } })
    const held = fake.testnet.account(OWNER).openOrdersAnswer(null) as { cloid: string | null; isTrigger: boolean }[]
    expect(held.filter((order) => order.isTrigger).map((order) => order.cloid)).toEqual([CLOID, CLOID_2])
  })

  test("a spot pair is placed on its own asset id, with the base token's decimals, and its position is not kept", async () => {
    const fake = venue()
    fake.testnet.addToken({ name: "PURR", index: 1 }).addPair({ base: "PURR", quote: "USDC", index: 107 })
    const spot = { asset: 10107, price: "1.4", size: "10" }
    expect(await post(fake, [limit(spot)])).toMatchObject([{ resting: {} }])
    expect(await post(fake, [limit({ ...spot, price: "1.23456" })])).toEqual([{ error: PRICE_OFF_TICK }])
    expect(await post(fake, [limit({ ...spot, price: "1.6" })])).toMatchObject([{ filled: { avgPx: "1.5" } }])
    expect(fake.testnet.account(OWNER).perpAnswer(null, fake.now)).toMatchObject({ assetPositions: [] })
  })
})

describe("the fake exchange misbehaving on an order", () => {
  test("lost applies the order and then fails, so a later lookup finds it; dropped applies nothing", async () => {
    const fake = venue()
    fake.testnet.exchange.inject("lost", { once: true }).inject("dropped", { once: true })
    const action: L1Action = { type: "order", orders: [limit({ cloid: CLOID })], grouping: "na" }
    const body = exchangeBodyOf(await signedBy(wallet, fake.now, { action }))
    await expect(postTo(fake, "testnet", body)).rejects.toThrow()
    expect(fake.testnet.account(OWNER).orderStatusAnswer(CLOID)).toMatchObject({ order: { status: "open" } })

    const other: L1Action = { type: "order", orders: [limit({ cloid: CLOID_2 })], grouping: "na" }
    await expect(
      postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now + 1, { action: other }))),
    ).rejects.toThrow()
    expect(fake.testnet.account(OWNER).orderStatusAnswer(CLOID_2)).toEqual({ status: "unknownOid" })
  })

  test("an order body it cannot read is the venue's 422 and uses no nonce", async () => {
    const fake = venue()
    const signed = exchangeBodyOf(
      await signedBy(wallet, fake.now, { action: { type: "order", orders: [limit()], grouping: "na" } }),
    )
    const body = { ...signed, action: { ...signed.action, orders: [{ a: "zero" }] } }
    expect((await postTo(fake, "testnet", body)).status).toBe(422)
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([])
  })
})
