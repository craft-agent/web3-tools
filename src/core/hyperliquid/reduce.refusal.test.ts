import { afterEach, describe, expect, test } from "bun:test"
import { buildReduce } from "./reduce.build"
import { checkReducePrices } from "./reduce.prices"
import { cleanReduceRigs, makeReduceRig, reduceArgs, tpslArgs, type ReduceRig } from "./reduce.testing"
import { venueEnv } from "./write"
import { OWNER } from "./write.fixtures"

afterEach(cleanReduceRigs)

/** The call is refused as `code` with `message` in its text, and nothing is posted or recorded. */
async function expectRefused(rig: ReduceRig, args: Record<string, unknown>, code: string, message: string) {
  const error = await rig.invoke(args).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code, message: expect.stringContaining(message) })
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("a reduce the gate refuses, before anyone is asked", () => {
  test.each([
    [
      "price with tpsl",
      tpslArgs({ price: "99" }),
      "`price` is not for `tpsl`: each leg is priced from its trigger, so leave `price` out.",
    ],
    [
      "tif with tpsl",
      tpslArgs({ tif: "gtc" }),
      "`tif` is for a `limit` reduce; the legs of `tpsl` fill at the market once triggered, so leave `tif` out.",
    ],
    [
      "tpsl with neither tp nor sl",
      tpslArgs({ tp: undefined, sl: undefined }),
      "`tpsl` needs a `tp`, an `sl`, or both.",
    ],
    ["tp with a close", reduceArgs({ tp: "110" }), "`tp` and `sl` are for `tpsl`; a `close` reduce takes a `price`."],
    [
      "sl with a limit reduce",
      reduceArgs({ kind: "limit", sl: "90" }),
      "`tp` and `sl` are for `tpsl`; a `limit` reduce takes a `price`.",
    ],
    [
      "a close with no price",
      reduceArgs({ price: undefined }),
      "A `close` needs a `price`, the worst price it may fill at.",
    ],
    [
      "a limit reduce with no price",
      reduceArgs({ kind: "limit", price: undefined }),
      "A `limit` reduce needs a `price`, its limit price.",
    ],
    [
      "tif with a close",
      reduceArgs({ tif: "ioc" }),
      "`tif` is for a `limit` reduce; a close is an immediate-or-cancel order, so leave `tif` out.",
    ],
  ])("%s is invalid_argument, and nothing is asked of the venue", async (_what, args, message) => {
    const rig = makeReduceRig()
    const approval = await rig.approve(args)
    expect(approval.refused).toMatchObject({ code: "invalid_argument", message })
    await expect(rig.invoke(args)).rejects.toMatchObject({ code: "invalid_argument", message })
    expect(rig.fake.requests).toEqual([])
  })

  test.each([
    [
      "a size with too many decimals, naming the valid sizes on either side",
      reduceArgs({ size: "1.23456" }),
      "the nearest valid sizes are 1.2345 below and 1.2346 above; it is never rounded.",
    ],
    [
      "a size under the smallest step",
      reduceArgs({ size: "0.00001" }),
      "the nearest valid size is 0.0001 (none below)",
    ],
    ["a size of 0", reduceArgs({ size: "0" }), "`size` must be more than 0."],
    [
      "a price off the step, naming the valid prices on either side",
      reduceArgs({ kind: "limit", price: "100.123" }),
      "the nearest valid prices are 100.12 below and 100.13 above; it is never rounded.",
    ],
    [
      "a close price off the step",
      reduceArgs({ price: "99.123" }),
      "The `price` 99.123 is not on the price step of BTC",
    ],
    ["a take-profit off the step", tpslArgs({ tp: "110.123" }), "The `tp` 110.123 is not on the price step of BTC"],
    ["a stop-loss off the step", tpslArgs({ sl: "89.999" }), "the nearest valid prices are 89.99 below and 90 above"],
    [
      "a take-profit and a stop-loss that are one price",
      tpslArgs({ tp: "100", sl: "100.0" }),
      "`tp` and `sl` are the same price",
    ],
  ])("%s is invalid_argument, and nothing is posted", async (_what, args, message) => {
    await expectRefused(makeReduceRig(), args, "invalid_argument", message)
  })

  test("a market the venue does not list is not_found, and a delisted perp takes no order", async () => {
    const rig = makeReduceRig()
    await expectRefused(rig, reduceArgs({ coin: "NOPE" }), "not_found", "No perp market")
    rig.fake.testnet.setOwnMarkets(["BTC", { name: "OLD", delisted: true }])
    await expectRefused(rig, reduceArgs({ coin: "OLD" }), "invalid_argument", "OLD is delisted on Hyperliquid testnet")
  })

  test("a spot pair holds no position to reduce, however it is named", async () => {
    const rig = makeReduceRig()
    for (const coin of ["@107", "PURR/USDC"]) {
      await expectRefused(
        rig,
        reduceArgs({ coin, price: "1.4", size: "10" }),
        "invalid_argument",
        "@107 is a spot pair, which holds no position to reduce; `coin` must be a perp.",
      )
    }
  })

  test("a wallet that is not here is refused before the venue is asked anything", async () => {
    const rig = makeReduceRig()
    expect((await rig.approve(reduceArgs({ account: "ghost" }))).refused).toMatchObject({ code: "unauthenticated" })
    await expect(rig.run(reduceArgs({ account: "ghost" }))).rejects.toMatchObject({ code: "unauthenticated" })
    expect(rig.fake.requests).toEqual([])
  })
})

describe("a reduce against the position the wallet holds (a long of 2 BTC, a short of 3 ETH)", () => {
  test("no position in the market is refused, and so is one that has been closed", async () => {
    const rig = makeReduceRig()
    const holds = (coin: string) =>
      `${OWNER} holds no position in ${coin} on Hyperliquid testnet, so there is nothing to reduce.`
    await expectRefused(rig, reduceArgs({ coin: "SOL" }), "invalid_argument", holds("SOL"))
    rig.fake.testnet.account(OWNER).applyFill("BTC", "-2")
    await expectRefused(rig, reduceArgs(), "invalid_argument", holds("BTC"))
  })

  test.each([
    [
      "a buy against a long",
      reduceArgs({ side: "buy", price: "101" }),
      "The position in BTC is long, which only a `sell` reduces; a `buy` would add to it.",
    ],
    [
      "a sell against a short",
      reduceArgs({ coin: "ETH", size: "1" }),
      "The position in ETH is short, which only a `buy` reduces; a `sell` would add to it.",
    ],
    [
      "a limit reduce on the side that adds",
      reduceArgs({ kind: "limit", side: "buy", price: "99" }),
      "which only a `sell` reduces",
    ],
    ["a take-profit on the side that adds", tpslArgs({ side: "buy" }), "which only a `sell` reduces"],
  ])("%s is refused naming the side that reduces it", async (_what, args, message) => {
    await expectRefused(makeReduceRig(), args, "invalid_argument", message)
  })

  test("a size above the position is refused naming the size held, and the whole position is not", async () => {
    const rig = makeReduceRig()
    await expectRefused(
      rig,
      reduceArgs({ size: "2.0001" }),
      "invalid_argument",
      "`size` 2.0001 is more than the position's size, 2; a reduce takes at most the size held.",
    )
    await expectRefused(
      rig,
      reduceArgs({ kind: "limit", price: "101", size: "2.5" }),
      "invalid_argument",
      "is more than the position's size, 2;",
    )
    expect((await rig.invoke(reduceArgs({ size: "2.00" }))).outcome).toBe("confirmed")
  })

  test("a take-profit and stop-loss take the whole position: one that names less or more is refused with the size held", async () => {
    const rig = makeReduceRig()
    for (const size of ["1", "2.5"]) {
      await expectRefused(
        rig,
        tpslArgs({ size }),
        "invalid_argument",
        `A \`tpsl\` covers the whole position, whose size is 2; \`size\` ${size} is not that.`,
      )
    }
    expect((await rig.invoke(tpslArgs({ size: "2.0" }))).outcome).toBe("confirmed")
  })

  test("a position a builder dex holds is read from that dex, and one the venue's own dex holds is not its", async () => {
    const rig = makeReduceRig()
    await expectRefused(
      rig,
      reduceArgs({ coin: "GOLD", dex: "xyz", size: "1.6", price: "99" }),
      "invalid_argument",
      "is more than the position's size, 1.5;",
    )
    expect((await rig.invoke(reduceArgs({ coin: "xyz:GOLD", size: "1.5" }))).outcome).toBe("confirmed")
  })
})

describe("a reduce's prices against the market (a mid of 100.25 and a mark of 100.2)", () => {
  test.each([
    [
      "a sell's worst price above the mid",
      reduceArgs({ price: "100.26" }),
      "A sell's worst price 100.26 is above the mid 100.25, where it could not fill; give a `price` from 95.2375 up to the mid.",
    ],
    [
      "a sell's more than 5% below it",
      reduceArgs({ price: "95.23" }),
      "A sell's worst price 95.23 is more than 5% below the mid 100.25; give a `price` from 95.2375 up to the mid.",
    ],
    [
      "a buy's worst price below the mid",
      reduceArgs({ coin: "ETH", side: "buy", price: "100.24" }),
      "A buy's worst price 100.24 is below the mid 100.25, where it could not fill; give a `price` from the mid up to 105.2625.",
    ],
    [
      "a buy's more than 5% above it",
      reduceArgs({ coin: "ETH", side: "buy", price: "105.27" }),
      "A buy's worst price 105.27 is more than 5% above the mid 100.25; give a `price` from the mid up to 105.2625.",
    ],
  ])("a close with %s is refused naming the bound, and nothing is posted", async (_what, args, message) => {
    const rig = makeReduceRig()
    const approval = await rig.approve(args)
    expect(approval.refused).toBeUndefined()
    expect(approval.description).toBeUndefined()
    await expectRefused(rig, args, "invalid_argument", message)
  })

  test("a close at the mid and one 5% beyond it are taken", async () => {
    const rig = makeReduceRig()
    expect((await rig.invoke(reduceArgs({ price: "100.25", size: "0.5" }))).orders[0]?.status).toBe("filled")
    expect((await rig.invoke(reduceArgs({ price: "95.24", size: "0.5" }))).orders[0]?.status).toBe("filled")
    expect((await rig.invoke(reduceArgs({ coin: "ETH", side: "buy", price: "105.26", size: "1" }))).outcome).toBe(
      "confirmed",
    )
  })

  test("a market with no mid cannot be checked, so no close is made on it", async () => {
    const rig = makeReduceRig()
    rig.fake.testnet.market.setPrices("BTC", { midPx: null })
    await expectRefused(
      rig,
      reduceArgs(),
      "invalid_argument",
      "BTC has no mid price on Hyperliquid testnet now, so a close's worst price cannot be checked; place a reduce-only limit order or try again later.",
    )
  })

  test("a limit reduce reads no price: it rests or takes the book wherever its price is", async () => {
    const rig = makeReduceRig()
    expect((await rig.invoke(reduceArgs({ kind: "limit", price: "500", size: "0.5" }))).orders[0]?.status).toBe(
      "resting",
    )
    expect((await rig.invoke(reduceArgs({ kind: "limit", price: "50", size: "0.5" }))).orders[0]?.status).toBe("filled")
  })

  test.each([
    [
      "a long's take-profit at the mark",
      tpslArgs({ tp: "100.2" }),
      "The `tp` of a sell that reduces a long must be above the mark price (100.2), or it would trigger at once; 100.2 is not.",
    ],
    [
      "a long's stop-loss above the mark",
      tpslArgs({ sl: "100.3", tp: undefined }),
      "The `sl` of a sell that reduces a long must be below the mark price (100.2), or it would trigger at once; 100.3 is not.",
    ],
    [
      "a short's take-profit above the mark",
      tpslArgs({ coin: "ETH", side: "buy", size: "3", tp: "101", sl: undefined }),
      "The `tp` of a buy that reduces a short must be below the mark price (100.2), or it would trigger at once; 101 is not.",
    ],
    [
      "a short's stop-loss below the mark",
      tpslArgs({ coin: "ETH", side: "buy", size: "3", tp: undefined, sl: "100" }),
      "The `sl` of a buy that reduces a short must be above the mark price (100.2), or it would trigger at once; 100 is not.",
    ],
  ])("%s would trigger at once, and is refused", async (_what, args, message) => {
    const rig = makeReduceRig()
    const approval = await rig.approve(args)
    expect(approval.refused).toBeUndefined()
    expect(approval.description).toBeUndefined()
    await expectRefused(rig, args, "invalid_argument", message)
  })

  test("a market with no mark (which a perp's listing always has) is checked against its mid, and with neither it cannot be", async () => {
    const rig = makeReduceRig()
    const args = rig.tool.input.parse(tpslArgs({ tp: "100.25" }))
    const env = venueEnv("testnet", rig.ctx, { fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })
    const plan = await buildReduce(args, env)
    const mid = plan.prices.mid
    expect(() => checkReducePrices({ ...plan, prices: { mid, mark: null } })).toThrow(
      "above the mid price (100.25), or it would trigger at once; 100.25 is not.",
    )
    expect(() => checkReducePrices({ ...plan, prices: { mid: null, mark: null } })).toThrow(
      "BTC has no mark or mid price on Hyperliquid testnet now, so a take profit and a stop loss cannot be checked against it; try again later.",
    )
  })
})
