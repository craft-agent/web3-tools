import { afterEach, describe, expect, test } from "bun:test"
import { checkPin } from "../../entry/pin"
import { cleanLeverageRigs, leverageArgs, makeLeverageRig, marginArgs, type LeverageRig } from "./leverage.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanLeverageRigs)

const account = (rig: LeverageRig) => rig.fake.testnet.account(OWNER)

/** Changes the venue at the third read of `type`: the gate reads it, `execute` reads it, and the lock reads it again. */
function moveUnderTheLock(rig: LeverageRig, type: string, change: () => void): void {
  rig.beforeInfo = (read, count) => {
    if (read === type && count === 3) change()
  }
}

/** The call is stale under the lock, nothing was signed, recorded or posted, and the message says the market moved and why. */
async function expectStale(rig: LeverageRig, args: Record<string, unknown>, reason: string): Promise<void> {
  const error = await rig.invoke(args).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code: "stale" })
  const { message } = error as Error
  expect(message).toContain("What the call was checked against changed, and it no longer passes: ")
  expect(message).toContain(reason)
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("a position that changes between the prompt and the run is stale, and nothing is posted", () => {
  test("a position closed by another client has no margin to change", async () => {
    const rig = makeLeverageRig()
    moveUnderTheLock(rig, "clearinghouseState", () => account(rig).applyFill("ETH", "3"))
    await expectStale(rig, marginArgs(), "holds no position in ETH")
  })

  test("a position that turned cross has no margin of its own, for a removal as for an addition", async () => {
    for (const direction of ["add", "remove"]) {
      const rig = makeLeverageRig()
      moveUnderTheLock(rig, "clearinghouseState", () => account(rig).applyLeverage("ETH", { type: "cross", value: 5 }))
      await expectStale(rig, marginArgs({ direction }), "is a cross one")
    }
  })

  test("a position that only changed its size or its margin is no reason to refuse, and it posts", async () => {
    const rig = makeLeverageRig()
    moveUnderTheLock(rig, "clearinghouseState", () => {
      account(rig).applyFill("ETH", "-1")
      account(rig).moveIsolatedMargin("ETH", "1")
    })
    expect((await rig.invoke(marginArgs())).outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
  })

  test("a position that no longer fits the prompt is refused at the pin as a new call would be, and nothing is posted", async () => {
    const rig = makeLeverageRig()
    const approval = await rig.approve(marginArgs())
    account(rig).applyFill("ETH", "3")
    await expect(checkPin(rig.tool, marginArgs(), rig.ctx, approval.pin)).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("holds no position in ETH"),
    })
    expect(rig.posts()).toEqual([])
  })
})

describe("a market that moves under the ledger's lock is stale too", () => {
  test("a maximum that falls below the leverage, a market that turns isolated only and one that is delisted", async () => {
    for (const [markets, reason] of [
      [[{ name: "BTC", maxLeverage: 4 }], "whose maximum is 4x"],
      [[{ name: "BTC", marginMode: "noCross" }], "BTC is isolated only"],
      [[{ name: "BTC", delisted: true }], "BTC is delisted"],
    ] as const) {
      const rig = makeLeverageRig()
      moveUnderTheLock(rig, "metaAndAssetCtxs", () => rig.fake.testnet.setOwnMarkets(markets))
      await expectStale(rig, leverageArgs(), reason)
    }
  })

  test("a market that is gone, or listed at another place, is stale", async () => {
    for (const markets of [["ETH"], ["ETH", "BTC"]] as const) {
      const rig = makeLeverageRig()
      moveUnderTheLock(rig, "metaAndAssetCtxs", () => rig.fake.testnet.setOwnMarkets(markets))
      await expect(rig.invoke(leverageArgs())).rejects.toMatchObject({ code: "stale" })
      expect(rig.posts()).toEqual([])
      expect(await rig.rows()).toEqual([])
    }
  })

  test("a margin market that turns strict isolated refuses the removal it was approved for", async () => {
    const rig = makeLeverageRig()
    moveUnderTheLock(rig, "metaAndAssetCtxs", () =>
      rig.fake.testnet.setOwnMarkets(["BTC", { name: "ETH", marginMode: "strictIsolated" }]),
    )
    await expectStale(rig, marginArgs({ direction: "remove" }), "ETH is strict isolated")
  })

  test("a leverage change reads no position at all, so one that moves is no reason to refuse it", async () => {
    const rig = makeLeverageRig()
    rig.beforeInfo = (type) => {
      if (type === "clearinghouseState") throw new Error("a leverage change read the position")
    }
    expect((await rig.invoke(leverageArgs())).outcome).toBe("confirmed")
  })
})
