import { afterEach, describe, expect, test } from "bun:test"
import { MAX_FACTS, wholeCallDescription } from "../describe"
import { cleanLeverageRigs, leverageArgs, makeLeverageRig, marginArgs, type LeverageRig } from "./leverage.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanLeverageRigs)

const whole = (rig: LeverageRig, args: Record<string, unknown>) => wholeCallDescription(rig.tool, args, rig.ctx)
const shown = async (rig: LeverageRig, args: Record<string, unknown>) => (await rig.approve(args)).description

describe("what a leverage change's prompt shows", () => {
  test("the effect first, then the market, then what is set", async () => {
    expect(await shown(makeLeverageRig(), leverageArgs())).toEqual({
      headline: 'Set the leverage of "BTC" on "Hyperliquid testnet"',
      facts: [
        { label: "Effect", value: "increase" },
        { label: "Market", value: "BTC (perp)" },
        { label: "Change", value: "set leverage to 5x, cross" },
      ],
    })
  })

  test("isolated is named as the mode, and a builder dex's perp names its dex", async () => {
    const rig = makeLeverageRig()
    const description = await shown(rig, leverageArgs({ coin: "GOLD", dex: "xyz", leverage: 3, mode: "isolated" }))
    expect(description?.facts).toEqual([
      { label: "Effect", value: "increase" },
      { label: "Market", value: "xyz:GOLD (perp on the dex xyz)" },
      { label: "Change", value: "set leverage to 3x, isolated" },
    ])
    expect((await shown(rig, leverageArgs({ network: "mainnet" })))?.headline).toBe(
      'Set the leverage of "BTC" on "Hyperliquid"',
    )
  })
})

describe("what a margin change's prompt shows", () => {
  test("margin added is a reduce, with the amount and the token it is in", async () => {
    expect(await shown(makeLeverageRig(), marginArgs({ amount: "10.50" }))).toEqual({
      headline: 'Change the isolated margin of "ETH" on "Hyperliquid testnet"',
      facts: [
        { label: "Effect", value: "reduce" },
        { label: "Market", value: "ETH (perp)" },
        { label: "Change", value: "add 10.5 USDC to the isolated margin" },
      ],
    })
  })

  test("margin removed is an increase", async () => {
    const description = await shown(makeLeverageRig(), marginArgs({ direction: "remove", amount: "0.000001" }))
    expect(description?.facts).toEqual([
      { label: "Effect", value: "increase" },
      { label: "Market", value: "ETH (perp)" },
      { label: "Change", value: "remove 0.000001 USDC from the isolated margin" },
    ])
  })

  test("a builder dex's collateral token is named as the venue names it", async () => {
    const rig = makeLeverageRig()
    const description = await shown(rig, marginArgs({ coin: "iso:ONLY", amount: "2" }))
    expect(description?.facts[1]).toEqual({ label: "Market", value: "iso:ONLY (perp on the dex iso)" })
    expect(description?.facts[2]).toEqual({ label: "Change", value: "add 2 USDH to the isolated margin" })
    const other = await shown(rig, marginArgs({ coin: "xyz:GOLD", amount: "2" }))
    expect(other?.facts[2]).toEqual({ label: "Change", value: "add 2 USDC to the isolated margin" })
  })

  test("what the account holds is in no fact: not its margin, its leverage or its position", async () => {
    const rig = makeLeverageRig()
    for (const args of [leverageArgs(), marginArgs(), marginArgs({ direction: "remove" })]) {
      const description = await whole(rig, args)
      expect(description?.facts.length).toBeLessThanOrEqual(MAX_FACTS)
      expect(JSON.stringify(description)).not.toMatch(/50\.0|rawUsd|\b20x\b|position's/)
    }
  })

  test("targets are the wallet and the market, each on its network", async () => {
    const rig = makeLeverageRig()
    expect((await rig.approve(leverageArgs())).resources).toEqual([
      `account:testnet/${OWNER}`,
      "market:testnet/perp/BTC",
    ])
    expect((await rig.approve(marginArgs({ coin: "xyz:GOLD", network: "mainnet" }))).resources).toEqual([
      `account:mainnet/${OWNER}`,
      "market:mainnet/dex/xyz/GOLD",
    ])
  })
})

describe("what the description is the same for", () => {
  test("the same arguments, whatever the clock, the prices and the account's margin do", async () => {
    const rig = makeLeverageRig()
    const first = await whole(rig, marginArgs())
    rig.clock.now += 3_600_000
    rig.fake.testnet.market.setPrices("ETH", { midPx: "90", markPx: "90" })
    rig.fake.testnet.account(OWNER).moveIsolatedMargin("ETH", "5")
    expect(first).toBeDefined()
    expect(await whole(rig, marginArgs())).toEqual(first)
  })

  test("the pins are the network, the sender and the wire of the action", async () => {
    expect((await whole(makeLeverageRig(), leverageArgs({ leverage: 4, mode: "isolated" })))?.pins).toEqual({
      network: "testnet",
      sender: OWNER,
      action: JSON.stringify({ type: "updateLeverage", asset: 0, isCross: false, leverage: 4 }),
    })
    expect((await whole(makeLeverageRig(), marginArgs({ direction: "remove", amount: "1.5" })))?.pins).toEqual({
      network: "testnet",
      sender: OWNER,
      action: JSON.stringify({ type: "updateIsolatedMargin", asset: 1, isBuy: true, ntli: -1_500_000 }),
    })
  })

  test("every argument that is signed or names the sender, the market or the network changes the pin", async () => {
    const rig = makeLeverageRig()
    const pinOf = async (args: Record<string, unknown>) => (await rig.approve(args)).pin
    const base = await pinOf(leverageArgs())
    expect(await pinOf(leverageArgs())).toBe(base)
    const margin = await pinOf(marginArgs())
    expect(await pinOf(marginArgs({ amount: "10.0" }))).toBe(margin)
    const others = [
      await pinOf(leverageArgs({ leverage: 6 })),
      await pinOf(leverageArgs({ mode: "isolated" })),
      await pinOf(leverageArgs({ coin: "ETH" })),
      await pinOf(leverageArgs({ network: "mainnet" })),
      margin,
      await pinOf(marginArgs({ amount: "11" })),
      await pinOf(marginArgs({ direction: "remove" })),
      await pinOf(marginArgs({ coin: "xyz:GOLD" })),
    ]
    expect(new Set([base, ...others]).size).toBe(others.length + 1)
  })
})
