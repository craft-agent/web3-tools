import { afterEach, describe, expect, test } from "bun:test"
import { checkPin } from "../../entry/pin"
import { MAX_FACTS, wholeCallDescription } from "../describe"
import { cleanOrderRigs, makeOrderRig, orderArgs, type OrderRig } from "./order.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanOrderRigs)

const whole = (rig: OrderRig, args: Record<string, unknown>) => wholeCallDescription(rig.tool, args, rig.ctx)
const shown = async (rig: OrderRig, changes: Record<string, unknown>) =>
  (await rig.approve(orderArgs(changes))).description

describe("what an order's prompt shows", () => {
  test("a limit buy with both legs: the effect first, then the market, how it is placed, the price, the legs, the size and the worth", async () => {
    expect(await shown(makeOrderRig(), { tp: "110", sl: "90" })).toEqual({
      headline: 'Buy "1" "BTC" on "Hyperliquid testnet"',
      facts: [
        { label: "Effect", value: "increase" },
        { label: "Market", value: "BTC (perp)" },
        { label: "Order", value: "limit, good till canceled" },
        { label: "Price", value: "at 100 or better" },
        { label: "Take profit", value: "triggers at 110, fills down to 99" },
        { label: "Stop loss", value: "triggers at 90, fills down to 81" },
        { label: "Size", value: "1 BTC" },
        { label: "Notional", value: "100 USDC" },
      ],
    })
  })

  test("a market sell has no legs here, says it fills now or not at all and gives its price as the worst", async () => {
    const description = await shown(makeOrderRig(), { type: "market", side: "sell", price: "99", size: "2.50" })
    expect(description).toEqual({
      headline: 'Sell "2.5" "BTC" on "Hyperliquid testnet"',
      facts: [
        { label: "Effect", value: "increase" },
        { label: "Market", value: "BTC (perp)" },
        { label: "Order", value: "market, fills now or not at all" },
        { label: "Price", value: "at 99 at the worst" },
        { label: "Size", value: "2.5 BTC" },
        { label: "Notional", value: "247.5 USDC" },
      ],
    })
  })

  test.each([
    ["gtc", "limit, good till canceled"],
    ["alo", "limit, post only"],
    ["ioc", "limit, fills now or not at all"],
  ])("a limit order with %s is %s", async (tif, text) => {
    expect((await shown(makeOrderRig(), { tif, price: "99" }))?.facts[2]).toEqual({ label: "Order", value: text })
  })

  test("a sell's legs buy: they fill up to their worst price", async () => {
    const description = await shown(makeOrderRig(), { side: "sell", price: "101", tp: "90", sl: "110" })
    expect(description?.facts.slice(4, 6)).toEqual([
      { label: "Take profit", value: "triggers at 90, fills up to 99" },
      { label: "Stop loss", value: "triggers at 110, fills up to 121" },
    ])
  })

  test("a builder dex's perp names the dex, a spot pair says it is spot, and the notional is in the pair's quote token", async () => {
    const rig = makeOrderRig()
    const dex = await shown(rig, { coin: "GOLD", dex: "xyz" })
    expect(dex?.facts[1]).toEqual({ label: "Market", value: "xyz:GOLD (perp on the dex xyz)" })
    const spot = await shown(rig, { coin: "PURR/USDC", price: "1.4", size: "10" })
    expect(spot?.facts.map((fact) => fact.value)).toEqual([
      "increase",
      "@107 (spot)",
      "limit, good till canceled",
      "at 1.4 or better",
      "10 @107",
      "14 USDC",
    ])
  })

  test("a perp of a dex that holds its margin in another token has its notional in that token", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet
      .addToken({ name: "USDH", index: 360 })
      .addDex({ name: "abc", collateralToken: 360, markets: ["ONE"] })
    const description = await shown(rig, { coin: "abc:ONE" })
    expect(description?.facts.at(-1)).toEqual({ label: "Notional", value: "100 USDH" })
  })

  test("the headline names mainnet by the venue's own name, and every fact is within the facts a prompt keeps", async () => {
    const rig = makeOrderRig()
    expect((await shown(rig, { network: "mainnet" }))?.headline).toBe('Buy "1" "BTC" on "Hyperliquid"')
    expect((await whole(rig, orderArgs({ tp: "110", sl: "90" })))?.facts.length).toBeLessThanOrEqual(MAX_FACTS)
  })

  test("targets are the wallet and the market, each on its network", async () => {
    const rig = makeOrderRig()
    expect((await rig.approve(orderArgs())).resources).toEqual([`account:testnet/${OWNER}`, "market:testnet/perp/BTC"])
    expect((await rig.approve(orderArgs({ coin: "xyz:GOLD", network: "mainnet" }))).resources).toEqual([
      `account:mainnet/${OWNER}`,
      "market:mainnet/dex/xyz/GOLD",
    ])
    expect((await rig.approve(orderArgs({ coin: "@107", price: "1.4", size: "10" }))).resources?.[1]).toBe(
      "market:testnet/spot/@107",
    )
  })
})

describe("what an order's description is the same for", () => {
  test("the same arguments, whatever the mid, the mark and the clock do within the band", async () => {
    const rig = makeOrderRig()
    const args = orderArgs({ type: "market", price: "101", tp: "110" })
    const first = await whole(rig, args)
    rig.clock.now += 3_600_000
    rig.fake.testnet.market.setPrices("BTC", { midPx: "100.5", markPx: "100.4" })
    const second = await whole(rig, args)
    expect(first).toBeDefined()
    expect(second).toEqual(first)
    expect(JSON.stringify(first)).not.toMatch(/100\.25|100\.2\b|100\.5|100\.4/)
  })

  test("the pins are the network, the sender and the wire of the action: no client ids, nonce or expiry", async () => {
    const description = await whole(makeOrderRig(), orderArgs({ tp: "110" }))
    expect(description?.pins).toEqual({
      network: "testnet",
      sender: OWNER,
      action: JSON.stringify({
        type: "order",
        orders: [
          { a: 0, b: true, p: "100", s: "1", r: false, t: { limit: { tif: "Gtc" } } },
          {
            a: 0,
            b: false,
            p: "99",
            s: "1",
            r: true,
            t: { trigger: { isMarket: true, triggerPx: "110", tpsl: "tp" } },
          },
        ],
        grouping: "normalTpsl",
      }),
    })
    expect(JSON.stringify(description?.pins)).not.toMatch(/nonce|expires|"c"/i)
  })
})

describe("what changes the pin", () => {
  test("every argument that is signed or names the sender, the market or the network", async () => {
    const rig = makeOrderRig()
    const pinOf = async (changes: Record<string, unknown>) => (await rig.approve(orderArgs(changes))).pin
    const base = await pinOf({})
    expect(await pinOf({})).toBe(base)
    expect(await pinOf({ size: "1.0" })).toBe(base)
    const others = [
      await pinOf({ side: "sell", price: "101" }),
      await pinOf({ type: "market", price: "101" }),
      await pinOf({ tif: "alo" }),
      await pinOf({ tif: "ioc", price: "101" }),
      await pinOf({ size: "2" }),
      await pinOf({ price: "99" }),
      await pinOf({ tp: "110" }),
      await pinOf({ sl: "90" }),
      await pinOf({ tp: "110", sl: "90" }),
      await pinOf({ tp: "111" }),
      await pinOf({ coin: "ETH" }),
      await pinOf({ coin: "xyz:GOLD" }),
      await pinOf({ network: "mainnet" }),
      await pinOf({ account: "savings" }),
    ]
    expect(new Set([base, ...others]).size).toBe(others.length + 1)
    for (const pin of [base, ...others]) expect(pin).toBeDefined()
  })

  test("a market that no longer passes the checks of the run is stale at the pin, and a changed asset id too", async () => {
    const rig = makeOrderRig()
    const approval = await rig.approve(orderArgs())
    rig.fake.testnet.setOwnMarkets(["ETH", "BTC"])
    await expect(checkPin(rig.tool, orderArgs(), rig.ctx, approval.pin)).rejects.toMatchObject({ code: "stale" })
    expect(rig.posts()).toEqual([])
  })
})

describe("a call the prompt cannot describe", () => {
  test("a market order past the band has no description: the call is refused when it runs", async () => {
    const rig = makeOrderRig()
    const args = orderArgs({ type: "market", price: "120" })
    const approval = await rig.approve(args)
    expect(approval.refused).toBeUndefined()
    expect(approval.description).toBeUndefined()
    await expect(rig.run(args)).rejects.toMatchObject({ code: "invalid_argument" })
  })
})
