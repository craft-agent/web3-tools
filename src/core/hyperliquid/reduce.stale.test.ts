import { afterEach, describe, expect, test } from "bun:test"
import { checkPin } from "../../entry/pin"
import { cleanReduceRigs, makeReduceRig, reduceArgs, tpslArgs, type ReduceRig } from "./reduce.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanReduceRigs)

/** Changes the venue at the third read of the account's state: the gate reads it, `execute` reads it, and the lock reads it again. */
function moveUnderTheLock(rig: ReduceRig, change: () => void): void {
  rig.beforeInfo = (type, count) => {
    if (type === "clearinghouseState" && count === 3) change()
  }
}

const account = (rig: ReduceRig) => rig.fake.testnet.account(OWNER)

/** The call is stale under the lock, nothing was signed, recorded or posted, and the message says the market moved and why. */
async function expectStale(rig: ReduceRig, args: Record<string, unknown>, reason = ""): Promise<void> {
  const error = await rig.invoke(args).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code: "stale" })
  const { message } = error as Error
  expect(message).toContain("The market moved after the order was checked, and it no longer passes: ")
  expect(message).toContain(reason)
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("a position that changes between the prompt and the run is stale, and nothing is posted", () => {
  test.each([
    ["shrinks below the size", "-1.5", reduceArgs(), "`size` 1 is more than the position's size, 0.5"],
    ["is closed by another client", "-2", reduceArgs(), "holds no position in BTC"],
    ["flips to the other side", "-3", reduceArgs(), "which only a `buy` reduces; a `sell` would add to it"],
    ["grows, for a take-profit and stop-loss that cover the whole of it", "1", tpslArgs(), "whose size is 3"],
    ["shrinks, for the same", "-0.5", tpslArgs(), "whose size is 1.5"],
  ])("a position that %s", async (_what, delta, args, reason) => {
    const rig = makeReduceRig()
    moveUnderTheLock(rig, () => account(rig).applyFill("BTC", delta))
    await expectStale(rig, args, reason)
  })

  test("a position that grows is no reason to refuse a close that still fits, and it posts", async () => {
    const rig = makeReduceRig()
    moveUnderTheLock(rig, () => account(rig).applyFill("BTC", "1"))
    expect((await rig.invoke(reduceArgs())).outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
  })

  test("a position that no longer fits the prompt is refused at the pin as a new call would be, and nothing is posted", async () => {
    const rig = makeReduceRig()
    const approval = await rig.approve(tpslArgs())
    account(rig).applyFill("BTC", "-0.5")
    await expect(checkPin(rig.tool, tpslArgs(), rig.ctx, approval.pin)).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("whose size is 1.5"),
    })
    expect(rig.posts()).toEqual([])
  })
})

describe("a market that moves under the ledger's lock is stale too", () => {
  test.each([
    ["a mid that leaves the band, for a close", () => ({ midPx: "80" }), reduceArgs()],
    ["a mid that goes, for a close", () => ({ midPx: null }), reduceArgs()],
    ["a mark that passes a take-profit", () => ({ markPx: "120" }), tpslArgs()],
    ["a mark that falls through a stop-loss", () => ({ markPx: "85" }), tpslArgs()],
  ])("%s", async (_what, prices, args) => {
    const rig = makeReduceRig()
    rig.beforeInfo = (type, count) => {
      if (type === "metaAndAssetCtxs" && count === 3) rig.fake.testnet.market.setPrices("BTC", prices())
    }
    await expectStale(rig, args)
  })

  test("a limit reduce has no price to move: it posts however the mid moves under the lock", async () => {
    const rig = makeReduceRig()
    rig.beforeInfo = (type, count) => {
      if (type === "metaAndAssetCtxs" && count === 3) {
        rig.fake.testnet.market.setPrices("BTC", { midPx: "80", markPx: "80" })
      }
    }
    expect((await rig.invoke(reduceArgs({ kind: "limit", price: "150" }))).outcome).toBe("confirmed")
  })

  test("a market that is delisted, or gone, or listed at another place is stale", async () => {
    for (const markets of [[{ name: "BTC", delisted: true }], ["ETH"], ["ETH", "BTC"]] as const) {
      const rig = makeReduceRig()
      rig.beforeInfo = (type, count) => {
        if (type === "metaAndAssetCtxs" && count === 3) rig.fake.testnet.setOwnMarkets(markets)
      }
      await expect(rig.invoke(reduceArgs())).rejects.toMatchObject({ code: "stale" })
      expect(rig.posts()).toEqual([])
      expect(await rig.rows()).toEqual([])
    }
  })
})
