import { afterAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { exchangeBodyOf } from "../signer/sign.hyperliquid"
import type { L1Action, OrderLeg } from "./action"
import { FakeVenue, NOT_PLACED, PRICE_OFF_TICK, WOULD_INCREASE } from "./testing"
import { OWNER, postTo, signedBy, walletOf } from "./write.fixtures"

const wallet = walletOf()
afterAll(() => rmSync(wallet.stateDir, { recursive: true, force: true }))

const CLOID = "0x0123456789abcdef0123456789abcdef"

/** A reduce-only sell of 1 BTC (asset 0, a mid of 100.25) resting above the mid unless `changes` say otherwise. */
function reduceOnly(changes: Partial<OrderLeg> = {}, tif: "Gtc" | "Alo" | "Ioc" = "Gtc"): OrderLeg {
  return { asset: 0, isBuy: false, price: "150", size: "1", reduceOnly: true, type: { limit: tif }, ...changes }
}

const leg = (isBuy: boolean, trigger: string, kind: "tp" | "sl", changes: Partial<OrderLeg> = {}): OrderLeg => ({
  asset: 0,
  isBuy,
  price: trigger,
  size: "1",
  reduceOnly: true,
  type: { trigger: { price: trigger, kind } },
  ...changes,
})

/** The venue's statuses for an order action of `orders`, posted as `main`. */
async function post(
  fake: FakeVenue,
  orders: OrderLeg[],
  grouping: "na" | "normalTpsl" | "positionTpsl" = "na",
): Promise<unknown[]> {
  const action: L1Action = { type: "order", orders, grouping }
  const response = await postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now++, { action })))
  const answer = (await response.json()) as { status: string; response: { data: { statuses: unknown[] } } }
  expect(answer.status).toBe("ok")
  return answer.response.data.statuses
}

/** A venue where `main` holds `size` of BTC (signed). */
function venue(size?: string): FakeVenue {
  const fake = new FakeVenue()
  const account = fake.testnet.account(OWNER)
  if (size !== undefined) account.addPosition("BTC", { size })
  return fake
}

const resting = { resting: expect.objectContaining({ oid: expect.any(Number) }) }

describe("the fake exchange holds a reduce-only order to the position, as the venue does", () => {
  test.each([
    ["with no position", undefined, reduceOnly()],
    ["on the side of a long", "2", reduceOnly({ isBuy: true, price: "99" })],
    ["on the side of a short", "-2", reduceOnly()],
  ])("one %s would add to it and is that order's own refusal", async (_what, size, order) => {
    const fake = venue(size)
    expect(await post(fake, [order])).toEqual([{ error: WOULD_INCREASE }])
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toEqual([])
    expect(fake.testnet.account(OWNER).positionSize("BTC")).toBe(size ?? "0")
  })

  test("one that fills at once and is larger than the position would turn it over, and is refused too", async () => {
    const fake = venue("2")
    expect(await post(fake, [reduceOnly({ price: "99", size: "2.5" }, "Ioc")])).toEqual([{ error: WOULD_INCREASE }])
    expect(fake.testnet.account(OWNER).positionSize("BTC")).toBe("2")
  })

  test("one that rests may be larger than the position, since it can only reduce when it fills", async () => {
    expect(await post(venue("2"), [reduceOnly({ size: "5" })])).toEqual([resting])
  })

  test("a reduce that fills takes the position down, and one that takes it to zero leaves none", async () => {
    const fake = venue("2")
    expect(await post(fake, [reduceOnly({ price: "99", size: "0.5" }, "Ioc")])).toMatchObject([
      { filled: { totalSz: "0.5", avgPx: "100.25" } },
    ])
    expect(fake.testnet.account(OWNER).positionSize("BTC")).toBe("1.5")
    await post(fake, [reduceOnly({ price: "99", size: "1.5" }, "Ioc")])
    expect(fake.testnet.account(OWNER).positionSize("BTC")).toBe("0")
    expect(
      (fake.testnet.account(OWNER).perpAnswer(null, fake.now) as { assetPositions: unknown[] }).assetPositions,
    ).toEqual([])
  })

  test("a reduce of a short is a buy", async () => {
    const fake = venue("-2")
    expect(await post(fake, [reduceOnly({ isBuy: true, price: "101", size: "1" }, "Ioc")])).toMatchObject([
      { filled: {} },
    ])
    expect(fake.testnet.account(OWNER).positionSize("BTC")).toBe("-1")
  })

  test("it is held to the tick and the size step as any order is, and not to the minimum value", async () => {
    const fake = venue("2")
    expect(await post(fake, [reduceOnly({ price: "150.123" })])).toEqual([{ error: PRICE_OFF_TICK }])
    expect(await post(fake, [reduceOnly({ size: "0.05" })])).toEqual([resting])
  })
})

describe("the fake exchange answers a position's take-profit and stop-loss with the grouping positionTpsl", () => {
  test("each leg waits for its trigger and rests as a trigger order that belongs to the position", async () => {
    const fake = venue("2")
    const legs = [leg(false, "110", "tp", { cloid: CLOID }), leg(false, "90", "sl")]
    expect(await post(fake, legs, "positionTpsl")).toEqual(["waitingForTrigger", "waitingForTrigger"])
    const held = fake.testnet.account(OWNER).openOrdersAnswer(null) as {
      cloid: string | null
      reduceOnly: boolean
      isTrigger: boolean
      isPositionTpsl: boolean
      orderType: string
      triggerPx: string
    }[]
    expect(held.map((order) => [order.orderType, order.triggerPx, order.isTrigger, order.isPositionTpsl])).toEqual([
      ["Take Profit Market", "110", true, true],
      ["Stop Market", "90", true, true],
    ])
    expect(held[0]?.cloid).toBe(CLOID)
    expect(fake.testnet.account(OWNER).orderStatusAnswer(CLOID)).toMatchObject({ order: { status: "open" } })
  })

  test("a leg that does not trade against the position is refused, with none held", async () => {
    for (const [size, legs] of [
      [undefined, [leg(false, "110", "tp")]],
      ["2", [leg(true, "90", "tp")]],
      ["-2", [leg(false, "110", "tp")]],
    ] as const) {
      const fake = venue(size)
      expect(await post(fake, [...legs], "positionTpsl")).toEqual([{ error: WOULD_INCREASE }])
      expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toEqual([])
    }
  })

  test("a leg refused on its own takes the others with it", async () => {
    const fake = venue("2")
    const statuses = await post(fake, [leg(false, "110.123", "tp"), leg(false, "90", "sl")], "positionTpsl")
    expect(statuses).toEqual([{ error: PRICE_OFF_TICK }, { error: NOT_PLACED }])
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toEqual([])
  })

  test("the legs of an order's own group are not held to a position, which the order opens", async () => {
    const fake = venue()
    const main: OrderLeg = { asset: 0, isBuy: true, price: "100", size: "1", reduceOnly: false, type: { limit: "Gtc" } }
    const statuses = await post(fake, [main, leg(false, "110", "tp")], "normalTpsl")
    expect(statuses).toMatchObject([resting, "waitingForFill"])
  })
})
