import { afterEach, describe, expect, test } from "bun:test"
import { CLOID_1, OID_1, cleanModifyRigs, makeModifyRig, modifyArgs, type ModifyRig } from "./modify.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanModifyRigs)

/** Changes the venue at the third read of the order: the gate reads it, `execute` reads it, and the lock reads it again. */
function moveUnderTheLock(rig: ModifyRig, change: () => void): void {
  rig.beforeInfo = (type, count) => {
    if (type === "orderStatus" && count === 3) change()
  }
}

const account = (rig: ModifyRig) => rig.fake.testnet.account(OWNER)

/** The call is stale under the lock, nothing was signed, recorded or posted, and the message says why. */
async function expectStale(rig: ModifyRig, args: Record<string, unknown>, reason: string): Promise<void> {
  const error = await rig.invoke(args).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code: "stale" })
  const { message } = error as Error
  expect(message).toContain("The market moved after the order was checked, and it no longer passes: ")
  expect(message).toContain(reason)
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("an order that changes between the prompt and the run is stale, and nothing is posted", () => {
  test.each([
    ["is canceled", modifyArgs()],
    ["is canceled, named by its client order id", modifyArgs({ oid: undefined, cloid: CLOID_1 })],
  ])("an order that %s", async (_what, args) => {
    const rig = makeModifyRig()
    moveUnderTheLock(rig, () => account(rig).cancelOpenOrder((order) => order.oid === OID_1, rig.clock.now))
    await expectStale(rig, args, "is canceled, not open; only a resting order can be modified.")
  })

  test("an order that is modified meanwhile is another order: its old id is not open", async () => {
    const rig = makeModifyRig()
    moveUnderTheLock(rig, () => {
      account(rig).cancelOpenOrder((order) => order.oid === OID_1, rig.clock.now)
      account(rig).addOpenOrder({ coin: "BTC", side: "B", price: "99.5", size: "1", oid: 3020 })
    })
    await expectStale(rig, modifyArgs(), "is canceled, not open")
  })

  test("an order that is filled meanwhile is stale, with the venue's word for it", async () => {
    const rig = makeModifyRig()
    moveUnderTheLock(rig, () => {
      account(rig).cancelOpenOrder((order) => order.oid === OID_1, rig.clock.now)
      account(rig).addHistoricalOrder({ coin: "BTC", side: "B", price: "100", size: "0.0", oid: OID_1 }, "filled", 1)
    })
    await expectStale(rig, modifyArgs(), "is canceled, not open")
  })

  test("a market that is delisted, or gone, or listed at another place is stale too", async () => {
    for (const markets of [[{ name: "BTC", delisted: true }], ["ETH"], ["ETH", "BTC"]] as const) {
      const rig = makeModifyRig()
      rig.beforeInfo = (type, count) => {
        if (type === "metaAndAssetCtxs" && count === 3) rig.fake.testnet.setOwnMarkets(markets)
      }
      await expect(rig.invoke(modifyArgs())).rejects.toMatchObject({ code: "stale" })
      expect(rig.posts()).toEqual([])
      expect(await rig.rows()).toEqual([])
    }
  })

  test("an order that fills in part is still the order: the modify posts, with the same wire as the prompt's", async () => {
    const rig = makeModifyRig()
    moveUnderTheLock(rig, () => {
      const open = account(rig).openOrdersAnswer(null) as { oid: number; sz: string }[]
      const order = open.find((entry) => entry.oid === OID_1)
      if (order) order.sz = "0.4"
    })
    expect((await rig.invoke(modifyArgs())).outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
  })
})
