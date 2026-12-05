import { afterEach, describe, expect, test } from "bun:test"
import { cleanLeverageRigs, leverageArgs, makeLeverageRig, marginArgs, type LeverageRig } from "./leverage.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanLeverageRigs)

/** The call is refused as `code` with `message` in its text, by the gate before anyone is asked and by a bare call, and nothing is posted or recorded. */
async function expectRefused(rig: LeverageRig, args: Record<string, unknown>, code: string, message: string) {
  const approval = await rig.approve(args)
  expect(approval.refused).toMatchObject({ code, message: expect.stringContaining(message) })
  const error = await rig.invoke(args).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code, message: expect.stringContaining(message) })
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("a leverage the gate refuses", () => {
  test("a spot pair has neither leverage nor margin", async () => {
    const rig = makeLeverageRig()
    await expectRefused(
      rig,
      leverageArgs({ coin: "@107" }),
      "invalid_argument",
      "@107 is a spot pair, which has no leverage or margin to change; `coin` must be a perp.",
    )
    await expectRefused(rig, marginArgs({ coin: "PURR/USDC" }), "invalid_argument", "is a spot pair")
  })

  test("a market the venue does not list is not found, and a name that agrees with no dex is invalid", async () => {
    const rig = makeLeverageRig()
    await expectRefused(rig, leverageArgs({ coin: "DOGE" }), "not_found", 'No perp market "DOGE"')
    await expectRefused(rig, leverageArgs({ coin: "xyz:GOLD", dex: "iso" }), "invalid_argument", "make them agree")
  })

  test("a delisted perp takes no change", async () => {
    const rig = makeLeverageRig()
    await expectRefused(
      rig,
      leverageArgs({ coin: "iso:OLD", mode: "isolated" }),
      "invalid_argument",
      "iso:OLD is delisted on Hyperliquid testnet; a delisted perp takes no leverage or margin change.",
    )
    await expectRefused(rig, marginArgs({ coin: "OLD", dex: "iso" }), "invalid_argument", "iso:OLD is delisted")
  })

  test("a leverage above the market's maximum is refused, naming the maximum", async () => {
    const rig = makeLeverageRig()
    await expectRefused(
      rig,
      leverageArgs({ leverage: 21 }),
      "invalid_argument",
      "A leverage of 21x is more than BTC takes on Hyperliquid testnet, whose maximum is 20x.",
    )
    await expectRefused(
      rig,
      leverageArgs({ coin: "iso:LOW", mode: "isolated", leverage: 4 }),
      "invalid_argument",
      "A leverage of 4x is more than iso:LOW takes on Hyperliquid testnet, whose maximum is 3x.",
    )
  })

  test("the maximum itself is taken, in either mode", async () => {
    const rig = makeLeverageRig()
    await rig.invoke(leverageArgs({ leverage: 20 }))
    await rig.invoke(leverageArgs({ coin: "iso:LOW", leverage: 3, mode: "isolated" }))
    expect(rig.posts()).toHaveLength(2)
  })

  test.each([
    ["no_cross", "iso:ONLY"],
    ["strict_isolated", "iso:STRICT"],
  ])("cross on a market in the mode %s is refused, saying it is isolated only", async (_mode, coin) => {
    const rig = makeLeverageRig()
    await expectRefused(
      rig,
      leverageArgs({ coin, leverage: 2 }),
      "invalid_argument",
      `${coin} is isolated only on Hyperliquid testnet, so it takes no cross leverage; set \`mode\` to \`isolated\`.`,
    )
    await rig.invoke(leverageArgs({ coin, leverage: 2, mode: "isolated" }))
    expect(rig.posts()).toHaveLength(1)
  })

  test("a market that only the deprecated flag marks as isolated only refuses cross too", async () => {
    const rig = makeLeverageRig()
    rig.fake.testnet.setOwnMarkets([{ name: "BTC", onlyIsolated: true }])
    await expectRefused(rig, leverageArgs(), "invalid_argument", "BTC is isolated only")
  })

  test("a leverage change asks the venue for no account state", async () => {
    const rig = makeLeverageRig()
    await rig.invoke(leverageArgs())
    const types = rig.fake.requests.filter(({ path }) => path === "/info").map(({ type }) => type)
    expect(types).not.toContain("clearinghouseState")
    expect(types).not.toContain("activeAssetData")
  })
})

describe("a margin change the gate refuses", () => {
  test("a market the wallet holds no position in has no margin to change", async () => {
    const rig = makeLeverageRig()
    await expectRefused(
      rig,
      marginArgs({ coin: "SOL" }),
      "invalid_argument",
      `${OWNER} holds no position in SOL on Hyperliquid testnet, so it has no isolated margin to change.`,
    )
    await expectRefused(rig, marginArgs({ coin: "iso:PLAIN" }), "invalid_argument", "holds no position in iso:PLAIN")
  })

  test("a cross position has no margin of its own, for an addition and a removal alike", async () => {
    const rig = makeLeverageRig()
    const message =
      "The position in BTC on Hyperliquid testnet is a cross one, which has no margin of its own to add or remove; only an isolated position has."
    await expectRefused(rig, marginArgs({ coin: "BTC" }), "invalid_argument", message)
    await expectRefused(rig, marginArgs({ coin: "BTC", direction: "remove" }), "invalid_argument", message)
  })

  test("a removal on a market whose margin cannot be removed is refused, and an addition there is taken", async () => {
    const rig = makeLeverageRig()
    await expectRefused(
      rig,
      marginArgs({ coin: "iso:STRICT", direction: "remove", amount: "1" }),
      "invalid_argument",
      "iso:STRICT is strict isolated on Hyperliquid testnet, whose margin cannot be removed once added; `direction` can only be `add`.",
    )
    await rig.invoke(marginArgs({ coin: "iso:STRICT", amount: "1" }))
    expect(rig.posts()).toHaveLength(1)
  })

  test("a market that takes no cross margin still lets its margin be removed", async () => {
    const rig = makeLeverageRig()
    await rig.invoke(marginArgs({ coin: "iso:ONLY", direction: "remove", amount: "1" }))
    expect(rig.posts()).toHaveLength(1)
  })

  test("a position that cannot be read fails the call as the read's own error, and nothing is posted", async () => {
    const rig = makeLeverageRig()
    rig.fake.inject("testnet", "clearinghouseState", { status: 500, body: null })
    await expect(rig.invoke(marginArgs())).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.posts()).toEqual([])
  })

  test("a sender with no key here is refused before the venue is asked anything", async () => {
    const rig = makeLeverageRig()
    await expectRefused(rig, leverageArgs({ account: "nobody" }), "unauthenticated", 'No wallet "nobody"')
    expect(rig.fake.requests).toEqual([])
  })
})
