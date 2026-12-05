import { afterEach, describe, expect, test } from "bun:test"
import {
  OID_REDUCE,
  OID_SPOT,
  OID_TRIGGER,
  cleanModifyRigs,
  makeModifyRig,
  modifyArgs,
  type ModifyRig,
} from "./modify.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanModifyRigs)

/** The call is refused as `code` with `message` in its text, and nothing is posted or recorded. */
async function expectRefused(rig: ModifyRig, changes: Record<string, unknown>, code: string, message: string) {
  const approval = await rig.approve(modifyArgs(changes))
  expect(approval.refused).toMatchObject({ code, message: expect.stringContaining(message) })
  const error = await rig.invoke(modifyArgs(changes)).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code, message: expect.stringContaining(message) })
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("a modify the gate refuses, before anyone is asked", () => {
  test.each([
    [
      "a size with too many decimals, naming the valid sizes on either side",
      { size: "1.23456" },
      "the nearest valid sizes are 1.2345 below and 1.2346 above; it is never rounded.",
    ],
    ["a size of 0", { size: "0" }, "`size` must be more than 0."],
    ["a price of 0", { price: "0.00" }, "`price` must be more than 0."],
    [
      "a price off the step, naming the valid prices on either side",
      { price: "99.123" },
      "the nearest valid prices are 99.12 below and 99.13 above; it is never rounded.",
    ],
    [
      "a plain order worth under 10",
      { size: "0.05", price: "100" },
      "The order is worth 5 USDC (`size` times `price`), under the venue's minimum of 10 USDC.",
    ],
    [
      "the same price and size as the order's, however the figures are written",
      { price: "100.0", size: "1.00" },
      "The order 1001 already rests at 100 for 1; a modify to the same price and size would change nothing.",
    ],
  ])("%s is invalid_argument, and nothing is posted", async (_what, changes, message) => {
    await expectRefused(makeModifyRig(), changes, "invalid_argument", message)
  })

  test.each([
    ["the size alone", { price: "100", size: "2" }],
    ["the price alone", { price: "99", size: "1" }],
  ])("a change of %s is a change", async (_what, changes) => {
    const rig = makeModifyRig()
    expect((await rig.invoke(modifyArgs(changes))).outcome).toBe("confirmed")
  })

  test("an order that is not there is not_found, whichever way it is named", async () => {
    const rig = makeModifyRig()
    await expectRefused(rig, { oid: 4242 }, "not_found", "Hyperliquid testnet knows no order 4242 of this wallet")
    await expectRefused(
      rig,
      { oid: undefined, cloid: "0x00000000000000000000000000000001" },
      "not_found",
      "knows no client order 0x00000000000000000000000000000001 of this wallet; it may be filled, canceled or never placed, so there is nothing to modify.",
    )
  })

  test("an order that is filled or canceled is refused with its status", async () => {
    const rig = makeModifyRig()
    const account = rig.fake.testnet.account(OWNER)
    account.addHistoricalOrder(
      { coin: "BTC", side: "B", price: "100", size: "0.0", oid: 3001 },
      "filled",
      rig.clock.now,
    )
    account.addHistoricalOrder(
      { coin: "BTC", side: "B", price: "100", size: "1.0", oid: 3002 },
      "canceled",
      rig.clock.now,
    )
    await expectRefused(
      rig,
      { oid: 3001 },
      "invalid_argument",
      "The order 3001 is filled, not open; only a resting order can be modified.",
    )
    await expectRefused(rig, { oid: 3002 }, "invalid_argument", "The order 3002 is canceled, not open")
  })

  test("an order on another market than the coin is refused, naming where it is", async () => {
    const rig = makeModifyRig()
    await expectRefused(
      rig,
      { coin: "ETH" },
      "invalid_argument",
      "The order 1001 is on BTC, not on ETH; name the market it is on.",
    )
    await expectRefused(rig, { coin: "@107" }, "invalid_argument", "is on BTC, not on @107")
  })

  test.each([
    ["by its id", { oid: OID_TRIGGER }],
    ["by its client order id", { oid: undefined, cloid: "0x77777777777777777777777777777777" }],
  ])(
    "a trigger order, a take-profit or a stop-loss, is refused %s, with the advice to cancel and place again",
    async (_what, changes) => {
      const rig = makeModifyRig()
      rig.fake.testnet.account(OWNER).addOpenOrder({
        coin: "BTC",
        side: "A",
        price: "90",
        size: "1",
        oid: 3003,
        cloid: "0x77777777777777777777777777777777",
        reduceOnly: true,
        type: "Stop Market",
        tif: null,
        trigger: { price: "90", condition: "Price below 90" },
      })
      await expectRefused(
        rig,
        changes,
        "invalid_argument",
        "is a trigger order, such as a take-profit or a stop-loss, not a plain limit order, which is all a modify takes; cancel it and place the order again.",
      )
    },
  )

  test("a reduce-only order may be worth under 10: the gate passes it, with a notional of 7.5", async () => {
    const rig = makeModifyRig()
    const approval = await rig.approve(modifyArgs({ oid: OID_REDUCE, price: "150", size: "0.05" }))
    expect(approval.refused).toBeUndefined()
    expect(approval.description?.facts.at(-1)).toEqual({ label: "Notional", value: "7.5 USDC" })
  })

  test("a spot order may not be, since it is never reduce-only", async () => {
    await expectRefused(
      makeModifyRig(),
      { coin: "@107", oid: OID_SPOT, price: "1.4", size: "7" },
      "invalid_argument",
      "worth 9.8 USDC",
    )
  })

  test("a market the venue does not list is not_found, and a delisted perp takes no order", async () => {
    const rig = makeModifyRig()
    await expectRefused(rig, { coin: "NOPE" }, "not_found", "No perp market")
    rig.fake.testnet.setOwnMarkets(["ETH", { name: "BTC", delisted: true }])
    await expectRefused(rig, {}, "invalid_argument", "BTC is delisted on Hyperliquid testnet")
  })

  test("a spot order the venue says is reduce-only is an answer the tool does not trust", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet
      .account(OWNER)
      .addOpenOrder({ coin: "@107", side: "B", price: "1.4", size: "10", oid: 3004, reduceOnly: true })
    await expectRefused(
      rig,
      { coin: "@107", oid: 3004, price: "1.5", size: "10" },
      "upstream_error",
      "Hyperliquid testnet answered an unexpected order status.",
    )
  })

  test("a wallet that is not here is refused before the venue is asked anything", async () => {
    const rig = makeModifyRig()
    expect((await rig.approve(modifyArgs({ account: "ghost" }))).refused).toMatchObject({ code: "unauthenticated" })
    expect(rig.fake.requests).toEqual([])
  })

  test("an order of another wallet is not found: the venue knows it for its owner only", async () => {
    const rig = makeModifyRig()
    await expectRefused(rig, { account: "savings" }, "not_found", "knows no order 1001 of this wallet")
  })
})
