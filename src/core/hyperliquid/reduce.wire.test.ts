import { afterEach, describe, expect, test } from "bun:test"
import { effectOf } from "./effect"
import { cloidOf } from "./order.cloid"
import { postedAction } from "./order.testing"
import { buildReduce } from "./reduce.build"
import { cleanReduceRigs, makeReduceRig, reduceArgs, tpslArgs } from "./reduce.testing"
import { venueEnv } from "./write"
import { OWNER } from "./write.fixtures"

afterEach(cleanReduceRigs)

const trigger = (price: string, tpsl: "tp" | "sl") => ({ trigger: { isMarket: true, triggerPx: price, tpsl } })

describe("what a reduce signs, on the venue's own dex", () => {
  test.each([
    ["a close of a long", reduceArgs(), { a: 0, b: false, p: "99", s: "1", t: { limit: { tif: "Ioc" } } }],
    [
      "a close of a short",
      reduceArgs({ coin: "ETH", side: "buy", size: "3", price: "101" }),
      { a: 1, b: true, p: "101", s: "3", t: { limit: { tif: "Ioc" } } },
    ],
    [
      "a limit reduce, good till canceled by default",
      reduceArgs({ kind: "limit", price: "150" }),
      { a: 0, b: false, p: "150", s: "1", t: { limit: { tif: "Gtc" } } },
    ],
    [
      "a post-only limit reduce",
      reduceArgs({ kind: "limit", price: "150", tif: "alo" }),
      { a: 0, b: false, p: "150", s: "1", t: { limit: { tif: "Alo" } } },
    ],
    [
      "an immediate-or-cancel limit reduce",
      reduceArgs({ kind: "limit", price: "99", tif: "ioc" }),
      { a: 0, b: false, p: "99", s: "1", t: { limit: { tif: "Ioc" } } },
    ],
    [
      "a limit reduce of a short",
      reduceArgs({ coin: "ETH", kind: "limit", side: "buy", size: "1.5", price: "90" }),
      { a: 1, b: true, p: "90", s: "1.5", t: { limit: { tif: "Gtc" } } },
    ],
  ])("%s is one reduce-only limit order of grouping na, with its client order id", async (_what, args, order) => {
    const rig = makeReduceRig()
    await rig.invoke(args)
    expect(postedAction(rig)).toEqual({
      type: "order",
      orders: [{ ...order, r: true, c: cloidOf(OWNER, rig.clock.now, 0) }],
      grouping: "na",
    })
  })

  test("a take-profit and stop-loss on a long are sell legs that fill down to a tenth below their trigger", async () => {
    const rig = makeReduceRig()
    await rig.invoke(tpslArgs())
    expect(postedAction(rig)).toEqual({
      type: "order",
      orders: [
        { a: 0, b: false, p: "99", s: "2", r: true, t: trigger("110", "tp"), c: cloidOf(OWNER, rig.clock.now, 0) },
        { a: 0, b: false, p: "81", s: "2", r: true, t: trigger("90", "sl"), c: cloidOf(OWNER, rig.clock.now, 1) },
      ],
      grouping: "positionTpsl",
    })
  })

  test("on a short they are buy legs that fill up to a tenth above it", async () => {
    const rig = makeReduceRig()
    await rig.invoke(tpslArgs({ coin: "ETH", side: "buy", size: "3", tp: "90", sl: "110" }))
    expect(postedAction(rig).orders).toMatchObject([
      { a: 1, b: true, p: "99", s: "3", r: true, t: trigger("90", "tp") },
      { a: 1, b: true, p: "121", s: "3", r: true, t: trigger("110", "sl") },
    ])
  })

  test("only the leg that is given is signed, and a worst price off the step is moved towards its trigger", async () => {
    const rig = makeReduceRig()
    await rig.invoke(tpslArgs({ sl: undefined, tp: "101.01" }))
    expect(postedAction(rig).orders).toMatchObject([{ b: false, p: "90.91", t: trigger("101.01", "tp") }])
    expect(postedAction(rig).orders).toHaveLength(1)
    await rig.invoke(tpslArgs({ tp: undefined, sl: "99.99" }))
    expect(postedAction(rig, 1).orders).toMatchObject([{ p: "90", t: trigger("99.99", "sl") }])
  })
})

describe("what a reduce signs, on a builder dex", () => {
  test("a close and a take-profit and stop-loss are signed on the dex's own asset id", async () => {
    const rig = makeReduceRig()
    await rig.invoke(tpslArgs({ coin: "xyz:GOLD", size: "1.5" }))
    await rig.invoke(reduceArgs({ coin: "GOLD", dex: "xyz", size: "1.5" }))
    expect(postedAction(rig, 1).orders).toMatchObject([{ a: 110000, b: false, s: "1.5", r: true }])
    expect(postedAction(rig)).toMatchObject({
      grouping: "positionTpsl",
      orders: [
        { a: 110000, b: false, s: "1.5", r: true, t: trigger("110", "tp") },
        { a: 110000, b: false, s: "1.5", r: true, t: trigger("90", "sl") },
      ],
    })
  })
})

describe("what a reduce records and is", () => {
  test("every reduce is a row of the kind reduce, with the market's coin and the size in its smallest units", async () => {
    const rig = makeReduceRig()
    await rig.invoke(tpslArgs({ coin: "xyz:GOLD", size: "1.5" }))
    await rig.invoke(reduceArgs({ size: "1.25" }))
    expect(await rig.rows()).toMatchObject([
      { family: "hyperliquid", chain: "testnet", kind: "reduce", recipient: "xyz:GOLD", amount: "15000", token: null },
      { kind: "reduce", recipient: "BTC", amount: "12500" },
    ])
  })

  test("its effect is reduce for every kind, side and market, from the action that is signed", async () => {
    const rig = makeReduceRig()
    const env = venueEnv("testnet", rig.ctx, { fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })
    for (const changes of [
      reduceArgs(),
      reduceArgs({ kind: "limit", price: "150" }),
      reduceArgs({ coin: "ETH", side: "buy", size: "3", price: "101" }),
      reduceArgs({ coin: "xyz:GOLD", size: "1.5" }),
      tpslArgs(),
    ]) {
      const plan = await buildReduce(rig.tool.input.parse(changes), env)
      expect(effectOf(plan.action)).toBe("reduce")
      expect(plan.action.orders.every((order) => order.reduceOnly)).toBe(true)
    }
  })

  test("no order of the action is ever signed that is not reduce-only", async () => {
    const rig = makeReduceRig()
    for (const args of [tpslArgs(), reduceArgs({ kind: "limit", price: "150", tif: "alo" }), reduceArgs()]) {
      await rig.invoke(args)
    }
    for (const place of [0, 1, 2]) {
      expect(postedAction(rig, place).orders.every((order) => order.r === true)).toBe(true)
    }
  })
})
