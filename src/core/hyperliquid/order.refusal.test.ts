import { afterEach, describe, expect, test } from "bun:test"
import { cleanOrderRigs, makeOrderRig, orderArgs, type OrderRig } from "./order.testing"

afterEach(cleanOrderRigs)

/** The call is refused as `code` with `message` in its text, and nothing is posted or recorded. */
async function expectRefused(rig: OrderRig, changes: Record<string, unknown>, code: string, message: string) {
  const error = await rig.invoke(orderArgs(changes)).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code, message: expect.stringContaining(message) })
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("an order the gate refuses, before anyone is asked", () => {
  test.each([
    [
      "tif with a market order",
      { type: "market", price: "101", tif: "ioc" },
      "`tif` is for limit orders; a market order is an immediate-or-cancel limit order",
    ],
    [
      "a size with too many decimals, naming the valid sizes on either side",
      { size: "1.23456" },
      "the nearest valid sizes are 1.2345 below and 1.2346 above; it is never rounded.",
    ],
    [
      "a size under the smallest step, naming the one above",
      { size: "0.00001" },
      "the nearest valid size is 0.0001 (none below)",
    ],
    ["a size of 0", { size: "0" }, "`size` must be more than 0."],
    ["a price of 0", { price: "0.00" }, "`price` must be more than 0."],
    [
      "a price with too many decimals, naming the valid prices on either side",
      { price: "100.123" },
      "the nearest valid prices are 100.12 below and 100.13 above; it is never rounded.",
    ],
    [
      "a price with a sixth significant figure",
      { price: "1234.56" },
      "the nearest valid prices are 1234.5 below and 1234.6 above",
    ],
    [
      "a whole price above 99999 is fine but a fraction on it is not",
      { price: "123456.5", size: "0.1" },
      "the nearest valid prices are 123456 below and 123457 above",
    ],
    ["a take-profit off the step", { tp: "110.123" }, "The `tp` 110.123 is not on the price step of BTC"],
    ["a stop-loss off the step", { sl: "89.999" }, "the nearest valid prices are 89.99 below and 90 above"],
    [
      "an order worth under 10",
      { size: "0.05", price: "100" },
      "The order is worth 5 USDC (`size` times `price`), under the venue's minimum of 10 USDC.",
    ],
    [
      "a take-profit and a stop-loss that are one price",
      { tp: "110", sl: "110.00" },
      "`tp` and `sl` are the same price",
    ],
    [
      "a buy's take-profit at the limit price",
      { tp: "100" },
      "A buy's `tp` must be above the limit `price` (100), or it would trigger at once; 100 is not.",
    ],
    [
      "a buy's stop-loss above the limit price",
      { sl: "101" },
      "A buy's `sl` must be below the limit `price` (100), or it would trigger at once; 101 is not.",
    ],
    [
      "a sell's take-profit above the limit price",
      { side: "sell", price: "101", tp: "102" },
      "A sell's `tp` must be below the limit `price` (101), or it would trigger at once; 102 is not.",
    ],
    [
      "a sell's stop-loss below the limit price",
      { side: "sell", price: "101", sl: "100" },
      "A sell's `sl` must be above the limit `price` (101), or it would trigger at once; 100 is not.",
    ],
  ])("%s is invalid_argument, and nothing is posted", async (_what, changes, message) => {
    const rig = makeOrderRig()
    const approval = await rig.approve(orderArgs(changes))
    expect(approval.refused).toMatchObject({ code: "invalid_argument", message: expect.stringContaining(message) })
    await expectRefused(rig, changes, "invalid_argument", message)
  })

  test("a market the venue does not list is not_found, and a delisted perp takes no order", async () => {
    const rig = makeOrderRig()
    await expectRefused(rig, { coin: "NOPE" }, "not_found", "No perp market")
    rig.fake.testnet.setOwnMarkets(["BTC", { name: "OLD", delisted: true }])
    await expectRefused(rig, { coin: "OLD" }, "invalid_argument", "OLD is delisted on Hyperliquid testnet")
  })

  test("a leg on a spot pair is refused, however it is named", async () => {
    const rig = makeOrderRig()
    for (const coin of ["@107", "PURR/USDC"]) {
      await expectRefused(
        rig,
        { coin, price: "1.4", size: "10", tp: "2" },
        "invalid_argument",
        "`tp` and `sl` are for perps",
      )
    }
    await expectRefused(rig, { coin: "@107", price: "1.4", size: "10", sl: "1" }, "invalid_argument", "for perps")
  })

  test("a spot price is checked against the pair's own decimals (8 less the base token's), and its notional in its quote token", async () => {
    const rig = makeOrderRig()
    await expectRefused(
      rig,
      { coin: "@107", price: "1.23456", size: "10" },
      "invalid_argument",
      "1.2345 below and 1.2346 above",
    )
    await expectRefused(rig, { coin: "@107", price: "1.4", size: "7" }, "invalid_argument", "worth 9.8 USDC")
  })

  test("a builder dex's perp is checked as the market it is", async () => {
    const rig = makeOrderRig()
    await expectRefused(
      rig,
      { coin: "GOLD", dex: "xyz", price: "100.123" },
      "invalid_argument",
      "100.12 below and 100.13 above",
    )
    await expectRefused(rig, { coin: "xyz:GOLD", dex: "abc" }, "invalid_argument", "not of dex")
  })

  test("a wallet that is not here is refused before the venue is asked anything", async () => {
    const rig = makeOrderRig()
    expect((await rig.approve(orderArgs({ account: "ghost" }))).refused).toMatchObject({ code: "unauthenticated" })
    await expect(rig.run(orderArgs({ account: "ghost" }))).rejects.toMatchObject({ code: "unauthenticated" })
    expect(rig.fake.requests).toEqual([])
  })

  test("a spot pair named by a ticker two pairs share is refused with candidates", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet
      .addToken({ name: "AAA", index: 2 })
      .addPair({ base: "AAA", quote: "USDC", index: 5 })
      .addPair({ base: "AAA", quote: "USDC", index: 6 })
    await expectRefused(rig, { coin: "AAA/USDC", price: "1.4", size: "10" }, "invalid_argument", "AAA/USDC")
  })
})

describe("an order whose price is not on the step is never rounded", () => {
  test("every value of the call is the one that is signed, or the call is refused", async () => {
    const rig = makeOrderRig()
    for (const price of ["100.1", "100.12", "100", "99.99"]) {
      await rig.invoke(orderArgs({ price, side: "sell" }))
    }
    const posted = rig
      .posts()
      .map((request) => (request.body as { action: { orders: { p: string }[] } }).action.orders[0]?.p)
    expect(posted).toEqual(["100.1", "100.12", "100", "99.99"])
  })

  test("a value written with trailing zeros is the same value, signed without them", async () => {
    const rig = makeOrderRig()
    await rig.invoke(orderArgs({ price: "100.10", size: "1.2500" }))
    expect(rig.posts()[0]?.body).toMatchObject({ action: { orders: [{ p: "100.1", s: "1.25" }] } })
  })
})
