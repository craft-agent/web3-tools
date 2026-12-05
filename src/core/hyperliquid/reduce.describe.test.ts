import { afterEach, describe, expect, test } from "bun:test"
import { MAX_FACTS, wholeCallDescription } from "../describe"
import { cleanReduceRigs, makeReduceRig, reduceArgs, tpslArgs, type ReduceRig } from "./reduce.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanReduceRigs)

const whole = (rig: ReduceRig, args: Record<string, unknown>) => wholeCallDescription(rig.tool, args, rig.ctx)
const shown = async (rig: ReduceRig, args: Record<string, unknown>) => (await rig.approve(args)).description

describe("what a reduce's prompt shows", () => {
  test("a close of a long: the effect first, then the market, how it is placed, the side, the worst price and the size", async () => {
    expect(await shown(makeReduceRig(), reduceArgs())).toEqual({
      headline: 'Reduce "BTC" by "1" on "Hyperliquid testnet"',
      facts: [
        { label: "Effect", value: "reduce" },
        { label: "Market", value: "BTC (perp)" },
        { label: "Order", value: "close, fills now or not at all" },
        { label: "Side", value: "sell, reducing a long" },
        { label: "Price", value: "at 99 at the worst" },
        { label: "Size", value: "1 BTC" },
      ],
    })
  })

  test("a close of a short says buy, reducing a short", async () => {
    const description = await shown(
      makeReduceRig(),
      reduceArgs({ coin: "ETH", side: "buy", size: "2.50", price: "101" }),
    )
    expect(description?.headline).toBe('Reduce "ETH" by "2.5" on "Hyperliquid testnet"')
    expect(description?.facts.map((fact) => fact.value)).toEqual([
      "reduce",
      "ETH (perp)",
      "close, fills now or not at all",
      "buy, reducing a short",
      "at 101 at the worst",
      "2.5 ETH",
    ])
  })

  test.each([
    ["gtc", "reduce-only limit, good till canceled"],
    ["alo", "reduce-only limit, post only"],
    ["ioc", "reduce-only limit, fills now or not at all"],
  ])("a limit reduce with %s is %s, and its price is the best it fills at", async (tif, text) => {
    const description = await shown(makeReduceRig(), reduceArgs({ kind: "limit", tif, price: "99" }))
    expect(description?.facts.slice(2, 5)).toEqual([
      { label: "Order", value: text },
      { label: "Side", value: "sell, reducing a long" },
      { label: "Price", value: "at 99 or better" },
    ])
  })

  test("a limit reduce with no tif is good till canceled", async () => {
    const description = await shown(makeReduceRig(), reduceArgs({ kind: "limit", price: "150" }))
    expect(description?.facts[2]).toEqual({ label: "Order", value: "reduce-only limit, good till canceled" })
  })

  test("a take-profit and stop-loss on a long have no price, and their legs sell down to a tenth below their trigger", async () => {
    expect(await shown(makeReduceRig(), tpslArgs())).toEqual({
      headline: 'Reduce "BTC" by "2" on "Hyperliquid testnet"',
      facts: [
        { label: "Effect", value: "reduce" },
        { label: "Market", value: "BTC (perp)" },
        { label: "Order", value: "take profit and stop loss on the position" },
        { label: "Side", value: "sell, reducing a long" },
        { label: "Take profit", value: "triggers at 110, fills down to 99" },
        { label: "Stop loss", value: "triggers at 90, fills down to 81" },
        { label: "Size", value: "2 BTC" },
      ],
    })
  })

  test("on a short the legs buy: they fill up to a tenth above their trigger, and one that is given alone is the only leg", async () => {
    const rig = makeReduceRig()
    const both = await shown(rig, tpslArgs({ coin: "ETH", side: "buy", size: "3", tp: "90", sl: "110" }))
    expect(both?.facts.slice(3, 6)).toEqual([
      { label: "Side", value: "buy, reducing a short" },
      { label: "Take profit", value: "triggers at 90, fills up to 99" },
      { label: "Stop loss", value: "triggers at 110, fills up to 121" },
    ])
    const alone = await shown(rig, tpslArgs({ coin: "ETH", side: "buy", size: "3", tp: undefined, sl: "110" }))
    expect(alone?.facts.map((fact) => fact.label)).toEqual(["Effect", "Market", "Order", "Side", "Stop loss", "Size"])
  })

  test("a builder dex's perp names the dex, and the headline names mainnet by the venue's own name", async () => {
    const rig = makeReduceRig()
    const dex = await shown(rig, reduceArgs({ coin: "GOLD", dex: "xyz", size: "1.5" }))
    expect(dex?.facts[1]).toEqual({ label: "Market", value: "xyz:GOLD (perp on the dex xyz)" })
    expect((await shown(rig, reduceArgs({ network: "mainnet" })))?.headline).toBe(
      'Reduce "BTC" by "1" on "Hyperliquid"',
    )
  })

  test("no fact of any kind holds the position, the mid or the mark, and every fact is within those a prompt keeps", async () => {
    const rig = makeReduceRig()
    for (const args of [reduceArgs(), tpslArgs()]) {
      const description = await whole(rig, args)
      expect(description?.facts.length).toBeLessThanOrEqual(MAX_FACTS)
      expect(JSON.stringify(description)).not.toMatch(/100\.25|100\.2\b|position's size/)
    }
  })

  test("targets are the wallet and the market, each on its network", async () => {
    const rig = makeReduceRig()
    expect((await rig.approve(reduceArgs())).resources).toEqual([`account:testnet/${OWNER}`, "market:testnet/perp/BTC"])
    expect((await rig.approve(reduceArgs({ coin: "xyz:GOLD", network: "mainnet", size: "1.5" }))).resources).toEqual([
      `account:mainnet/${OWNER}`,
      "market:mainnet/dex/xyz/GOLD",
    ])
  })
})

describe("what a reduce's description is the same for", () => {
  test("the same arguments, whatever the mid, the mark and the clock do within the band, and the position's size at the run", async () => {
    const rig = makeReduceRig()
    const first = await whole(rig, reduceArgs())
    rig.clock.now += 3_600_000
    rig.fake.testnet.market.setPrices("BTC", { midPx: "100.5", markPx: "100.4" })
    rig.fake.testnet.account(OWNER).applyFill("BTC", "0.5")
    expect(first).toBeDefined()
    expect(await whole(rig, reduceArgs())).toEqual(first)
  })

  test("the pins are the network, the sender and the wire of the action: no client ids, nonce or expiry", async () => {
    const description = await whole(makeReduceRig(), tpslArgs())
    expect(description?.pins).toEqual({
      network: "testnet",
      sender: OWNER,
      action: JSON.stringify({
        type: "order",
        orders: [
          {
            a: 0,
            b: false,
            p: "99",
            s: "2",
            r: true,
            t: { trigger: { isMarket: true, triggerPx: "110", tpsl: "tp" } },
          },
          { a: 0, b: false, p: "81", s: "2", r: true, t: { trigger: { isMarket: true, triggerPx: "90", tpsl: "sl" } } },
        ],
        grouping: "positionTpsl",
      }),
    })
    expect(JSON.stringify(description?.pins)).not.toMatch(/nonce|expires|"c"/i)
  })

  test("every argument that is signed or names the sender, the market or the network changes the pin", async () => {
    const rig = makeReduceRig()
    const pinOf = async (args: Record<string, unknown>) => (await rig.approve(args)).pin
    const base = await pinOf(reduceArgs())
    expect(await pinOf(reduceArgs())).toBe(base)
    expect(await pinOf(reduceArgs({ size: "1.0" }))).toBe(base)
    const others = [
      await pinOf(reduceArgs({ price: "98" })),
      await pinOf(reduceArgs({ size: "0.5" })),
      await pinOf(reduceArgs({ kind: "limit" })),
      await pinOf(reduceArgs({ kind: "limit", tif: "alo" })),
      await pinOf(reduceArgs({ coin: "ETH", side: "buy", price: "101" })),
      await pinOf(reduceArgs({ network: "mainnet" })),
      await pinOf(tpslArgs()),
      await pinOf(tpslArgs({ tp: "111" })),
      await pinOf(tpslArgs({ sl: undefined })),
    ]
    expect(new Set([base, ...others]).size).toBe(others.length + 1)
  })
})
