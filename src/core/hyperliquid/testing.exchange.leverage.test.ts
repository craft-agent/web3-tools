import { afterAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { exchangeBodyOf } from "../signer/sign.hyperliquid"
import type { L1Action } from "./action"
import { FakeVenue } from "./testing"
import {
  CROSS_NOT_ALLOWED,
  LEVERAGE_ABOVE_MAXIMUM,
  MARGIN_TOO_LOW,
  NOT_A_PERP,
  NOT_ISOLATED,
} from "./testing.exchange.leverage"
import { OWNER, postTo, signedBy, walletOf } from "./write.fixtures"

const wallet = walletOf()
afterAll(() => rmSync(wallet.stateDir, { recursive: true, force: true }))

const DONE = { status: "ok", response: { type: "default" } }

/** A venue where `main` holds an isolated long of BTC with 10 of margin and a cross short of ETH; BTC takes 40x, ETH 10x and only isolated, SOL 5x. */
function venue(): FakeVenue {
  const fake = new FakeVenue()
  fake.testnet
    .setOwnMarkets([
      { name: "BTC", maxLeverage: 40 },
      { name: "ETH", maxLeverage: 10, marginMode: "noCross" },
      { name: "SOL", maxLeverage: 5, onlyIsolated: true },
    ])
    .account(OWNER)
    .addPosition("BTC", { size: "1", leverage: { type: "isolated", value: 3, rawUsd: "10.0" } })
    .addPosition("ETH", { size: "-2" })
  return fake
}

/** The venue's answer to `action` posted as `main`, with a nonce a step above the last. */
async function post(fake: FakeVenue, action: L1Action): Promise<unknown> {
  const response = await postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now++, { action })))
  return response.json()
}

const leverage = (asset: number, isCross: boolean, value: number): L1Action => ({
  type: "updateLeverage",
  asset,
  isCross,
  leverage: value,
})

const margin = (asset: number, ntli: number): L1Action => ({ type: "updateIsolatedMargin", asset, ntli })

const err = (response: string) => ({ status: "err", response })

const activeLeverage = (fake: FakeVenue, coin: string) =>
  (fake.testnet.account(OWNER).activeAssetAnswer(coin) as { leverage: unknown }).leverage

describe("the fake exchange takes a leverage change as the venue does", () => {
  test("it sets the leverage of the market, which activeAssetData and the position then report", async () => {
    const fake = venue()
    expect(await post(fake, leverage(0, false, 7))).toEqual(DONE)
    expect(activeLeverage(fake, "BTC")).toEqual({ type: "isolated", value: 7 })
    const { assetPositions } = fake.testnet.account(OWNER).perpAnswer(null, fake.now) as {
      assetPositions: { position: { coin: string; leverage: unknown } }[]
    }
    expect(assetPositions[0]?.position.leverage).toEqual({ type: "isolated", value: 7, rawUsd: "10.0" })

    expect(await post(fake, leverage(0, true, 40))).toEqual(DONE)
    expect(activeLeverage(fake, "BTC")).toEqual({ type: "cross", value: 40 })
  })

  test("a market without a position has the leverage too, and the others keep theirs", async () => {
    const fake = venue()
    await post(fake, leverage(2, false, 4))
    expect(activeLeverage(fake, "SOL")).toEqual({ type: "isolated", value: 4 })
    expect(activeLeverage(fake, "BTC")).toEqual({ type: "isolated", value: 3 })
  })

  test("one above the market's maximum is the whole action's err, and changes nothing", async () => {
    const fake = venue()
    expect(await post(fake, leverage(0, true, 41))).toEqual(err(LEVERAGE_ABOVE_MAXIMUM))
    expect(await post(fake, leverage(1, false, 11))).toEqual(err(LEVERAGE_ABOVE_MAXIMUM))
    expect(activeLeverage(fake, "BTC")).toEqual({ type: "isolated", value: 3 })
  })

  test("cross on a market the venue marks isolated only, by either of its words, is refused", async () => {
    const fake = venue()
    expect(await post(fake, leverage(1, true, 2))).toEqual(err(CROSS_NOT_ALLOWED))
    expect(await post(fake, leverage(2, true, 2))).toEqual(err(CROSS_NOT_ALLOWED))
    expect(await post(fake, leverage(1, false, 2))).toEqual(DONE)
  })

  test("an asset that is no listed perp is refused, and a refused action still uses its nonce", async () => {
    const fake = venue()
    expect(await post(fake, leverage(10_107, true, 2))).toEqual(err(NOT_A_PERP))
    expect(await post(fake, leverage(99, true, 2))).toEqual(err(NOT_A_PERP))
    expect(fake.testnet.exchange.nonces(OWNER)).toHaveLength(2)
  })
})

describe("the fake exchange takes a margin change as the venue does", () => {
  const heldMargin = (fake: FakeVenue) => fake.testnet.account(OWNER).isolatedMargin("BTC")

  test("it adds to the margin of an isolated position and takes from it, in millionths", async () => {
    const fake = venue()
    expect(await post(fake, margin(0, 2_500_000))).toEqual(DONE)
    expect(heldMargin(fake)).toBe("12.5")
    expect(await post(fake, margin(0, -12_499_999))).toEqual(DONE)
    expect(heldMargin(fake)).toBe("0.000001")
  })

  test("a removal of more than the position holds is refused whole, and one of exactly that leaves none", async () => {
    const fake = venue()
    expect(await post(fake, margin(0, -10_000_001))).toEqual(err(MARGIN_TOO_LOW))
    expect(heldMargin(fake)).toBe("10.0")
    expect(await post(fake, margin(0, -10_000_000))).toEqual(DONE)
    expect(heldMargin(fake)).toBe("0")
  })

  test("a position that is cross, or not there, has no margin to move", async () => {
    const fake = venue()
    expect(await post(fake, margin(1, 1_000_000))).toEqual(err(NOT_ISOLATED))
    expect(await post(fake, margin(2, 1_000_000))).toEqual(err(NOT_ISOLATED))
    expect(await post(fake, margin(99, 1_000_000))).toEqual(err(NOT_A_PERP))
  })

  test("a builder dex's market is found by its asset id", async () => {
    const fake = venue()
    fake.testnet.addDex({ name: "xyz", markets: ["GOLD"] })
    fake.testnet.account(OWNER).addPosition("xyz:GOLD", { size: "1", leverage: { type: "isolated", value: 2 } })
    expect(await post(fake, margin(110_000, 3_000_000))).toEqual(DONE)
    expect(fake.testnet.account(OWNER).isolatedMargin("xyz:GOLD")).toBe("3")
    expect(heldMargin(fake)).toBe("10.0")
  })

  test("a change whose fields the venue cannot read is HTTP 422 and uses no nonce", async () => {
    const fake = venue()
    const body = exchangeBodyOf(await signedBy(wallet, fake.now, { action: leverage(0, true, 5) }))
    for (const action of [
      { ...body.action, leverage: "5" },
      { ...body.action, isCross: "yes" },
    ]) {
      expect((await postTo(fake, "testnet", { ...body, action })).status).toBe(422)
    }
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([])
  })
})
