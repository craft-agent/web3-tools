import { afterEach, describe, expect, test } from "bun:test"
import { checkPin } from "../../entry/pin"
import { MAX_FACTS, wholeCallDescription } from "../describe"
import {
  CLOID_1,
  OID_2,
  OID_GOLD,
  OID_REDUCE,
  OID_SPOT,
  cleanModifyRigs,
  makeModifyRig,
  modifyArgs,
  type ModifyRig,
} from "./modify.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanModifyRigs)

const whole = (rig: ModifyRig, args: Record<string, unknown>) => wholeCallDescription(rig.tool, args, rig.ctx)
const shown = async (rig: ModifyRig, changes: Record<string, unknown>) =>
  (await rig.approve(modifyArgs(changes))).description

describe("what a modify's prompt shows", () => {
  test("a plain buy: the effect first, then the market, the order, what it replaces, the price, the size and the worth", async () => {
    expect(await shown(makeModifyRig(), {})).toEqual({
      headline: 'Modify an order on "BTC" on "Hyperliquid testnet"',
      facts: [
        { label: "Effect", value: "increase" },
        { label: "Market", value: "BTC (perp)" },
        { label: "Order", value: "buy limit, good till canceled" },
        { label: "Replaces", value: "order 1001" },
        { label: "Price", value: "at 99 or better" },
        { label: "Size", value: "1 BTC" },
        { label: "Notional", value: "99 USDC" },
      ],
    })
  })

  test("a post-only sell, named by its client order id: its time in force is the order's own, and so is the id given", async () => {
    const description = await shown(makeModifyRig(), { oid: undefined, cloid: CLOID_1, price: "100.5", size: "2.50" })
    expect(description?.facts.map((fact) => fact.value)).toEqual([
      "increase",
      "BTC (perp)",
      "buy limit, good till canceled",
      `client order ${CLOID_1}`,
      "at 100.5 or better",
      "2.5 BTC",
      "251.25 USDC",
    ])
    const sell = await shown(makeModifyRig(), { oid: OID_2, price: "201" })
    expect(sell?.facts[2]).toEqual({ label: "Order", value: "sell limit, post only" })
  })

  test("a reduce-only order says so, and its effect is reduce", async () => {
    const description = await shown(makeModifyRig(), { oid: OID_REDUCE, price: "160", size: "0.5" })
    expect(description?.facts.slice(0, 4)).toEqual([
      { label: "Effect", value: "reduce" },
      { label: "Market", value: "BTC (perp)" },
      { label: "Order", value: "sell limit, good till canceled, reduce-only" },
      { label: "Replaces", value: "order 1003" },
    ])
  })

  test("a builder dex's perp names the dex, and a spot pair says it is spot, with its notional in the quote token", async () => {
    const rig = makeModifyRig()
    const dex = await shown(rig, { coin: "xyz:GOLD", oid: OID_GOLD })
    expect(dex?.facts[1]).toEqual({ label: "Market", value: "xyz:GOLD (perp on the dex xyz)" })
    const spot = await shown(rig, { coin: "@107", oid: OID_SPOT, price: "1.45", size: "10" })
    expect(spot?.facts.map((fact) => fact.value)).toEqual([
      "increase",
      "@107 (spot)",
      "buy limit, good till canceled",
      "order 1005",
      "at 1.45 or better",
      "10 @107",
      "14.5 USDC",
    ])
  })

  test("the headline names mainnet by the venue's own name, and every fact is within the facts a prompt keeps", async () => {
    const rig = makeModifyRig()
    expect((await shown(rig, { network: "mainnet" }))?.headline).toBe('Modify an order on "BTC" on "Hyperliquid"')
    expect((await whole(rig, modifyArgs()))?.facts.length).toBeLessThanOrEqual(MAX_FACTS)
  })

  test("targets are the wallet and the market, each on its network", async () => {
    const rig = makeModifyRig()
    expect((await rig.approve(modifyArgs())).resources).toEqual([`account:testnet/${OWNER}`, "market:testnet/perp/BTC"])
    expect(
      (await rig.approve(modifyArgs({ coin: "@107", oid: OID_SPOT, price: "1.45", size: "10" }))).resources?.[1],
    ).toBe("market:testnet/spot/@107")
  })
})

describe("what a modify's description is the same for", () => {
  test("the same arguments, whatever the mid, the mark and the clock do, and however much of the order has filled", async () => {
    const rig = makeModifyRig()
    const first = await whole(rig, modifyArgs())
    rig.clock.now += 3_600_000
    rig.fake.testnet.market.setPrices("BTC", { midPx: "100.5", markPx: "100.4" })
    expect(first).toBeDefined()
    expect(await whole(rig, modifyArgs())).toEqual(first)
    expect(JSON.stringify(first)).not.toMatch(/100\.25|100\.2\b|100\.5|100\.4/)
  })

  test("the pins are the network, the sender and the wire of the action: the id given, no new client id, nonce or expiry", async () => {
    const description = await whole(makeModifyRig(), modifyArgs())
    expect(description?.pins).toEqual({
      network: "testnet",
      sender: OWNER,
      action: JSON.stringify({
        type: "batchModify",
        modifies: [{ oid: 1001, order: { a: 0, b: true, p: "99", s: "1", r: false, t: { limit: { tif: "Gtc" } } } }],
      }),
    })
    expect(JSON.stringify(description?.pins)).not.toMatch(/nonce|expires|"c"/i)
  })

  test("every argument that is signed or names the sender, the market or the network changes the pin", async () => {
    const rig = makeModifyRig()
    const pinOf = async (changes: Record<string, unknown>) => (await rig.approve(modifyArgs(changes))).pin
    const base = await pinOf({})
    expect(await pinOf({})).toBe(base)
    expect(await pinOf({ size: "1.0" })).toBe(base)
    const others = [
      await pinOf({ price: "98" }),
      await pinOf({ size: "2" }),
      await pinOf({ oid: undefined, cloid: CLOID_1 }),
      await pinOf({ oid: OID_2, price: "201" }),
      await pinOf({ network: "mainnet" }),
    ]
    expect(new Set([base, ...others]).size).toBe(others.length + 1)
    for (const pin of [base, ...others]) expect(pin).toBeDefined()
  })

  test("an order that is canceled between the prompt and the pin check can no longer be described, so its call is refused", async () => {
    const rig = makeModifyRig()
    const approval = await rig.approve(modifyArgs())
    rig.fake.testnet.account(OWNER).cancelOpenOrder((order) => order.oid === 1001, rig.clock.now)
    await expect(checkPin(rig.tool, modifyArgs(), rig.ctx, approval.pin)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    expect(rig.posts()).toEqual([])
  })
})
