import { afterEach, describe, expect, test } from "bun:test"
import { readUsage } from "../grant/usage"
import { BASE_MEASURE, MEASURING_READS, cleanGrantRigs, grantedRig, hold, infoTypes } from "./order.grants.testing"
import type { OrderRig } from "./order.testing"
import { orderArgs } from "./order.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanGrantRigs)

const forbiddenBy = (bound: string) => ({ code: "forbidden", details: { reason: "bound", bound } })
const SPOT = { coin: "@107", price: "1.4", size: "10" }

/** The call is refused whichever way it comes (the approval flow, or a bare call), and nothing is posted or recorded. */
async function expectRefused(rig: OrderRig, changes: Record<string, unknown>, refusal: object): Promise<void> {
  for (const call of [() => rig.run(orderArgs(changes)), () => rig.invoke(orderArgs(changes))]) {
    await expect(call()).rejects.toMatchObject(refusal)
  }
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("web3_hyperliquid_order under a grant that sets every bound", () => {
  const all = { market: ["testnet/perp/BTC"], notional: 101, leverage: 20, exposure: 101 }

  test("an order inside them runs and posts once; the ledger and the grant's usage record it", async () => {
    const rig = await grantedRig(all)
    const result = await rig.run(orderArgs())

    expect(result.outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ kind: "order", outcome: "confirmed", id: result.ledger_row }])
    const { grants } = rig.ctx
    const usage = await readUsage({ dir: grants!.dir, key: grants!.key })
    expect(usage).toMatchObject([
      { kind: "start", grant: "g1", tool: "web3_hyperliquid_order", measure: BASE_MEASURE },
      { kind: "end", outcome: "ok" },
    ])
  })

  test.each([
    ["a market the path does not cover", "market", { market: ["testnet/perp/ETH"] }, undefined],
    ["a market of another network", "market", { market: ["mainnet"] }, undefined],
    ["a notional one unit over", "notional", { notional: 100 }, undefined],
    ["a leverage above", "leverage", { leverage: 19 }, undefined],
    ["an exposure over", "exposure", { exposure: 100 }, undefined],
  ])("%s is forbidden, and nothing is posted", async (_what, bound, limits) => {
    const rig = await grantedRig({ ...all, ...limits })
    await expectRefused(rig, {}, forbiddenBy(bound))
  })

  test("a leverage the account set above the bound is forbidden, and the bound is met again when it is lowered", async () => {
    const rig = await grantedRig(all)
    rig.fake.testnet.account(OWNER).setLeverage("BTC", { type: "isolated", value: 21 })
    await expectRefused(rig, {}, forbiddenBy("leverage"))
    rig.fake.testnet.account(OWNER).setLeverage("BTC", { type: "cross", value: 20 })
    expect((await rig.run(orderArgs())).outcome).toBe("confirmed")
  })
})

describe("the notional bound", () => {
  test("is checked on the whole unit above a fraction: 10.01 is 11, so a bound of 10 refuses and 11 passes", async () => {
    for (const [notional, covered] of [
      [10, false],
      [11, true],
    ] as const) {
      const rig = await grantedRig({ notional })
      rig.fake.testnet.market.setPrices("BTC", { midPx: "10", markPx: "10" })
      if (covered) expect((await rig.run(orderArgs({ price: "10.01" }))).outcome).toBe("confirmed")
      else await expectRefused(rig, { price: "10.01" }, forbiddenBy("notional"))
    }
  })

  test("a buy or a sell below the market is held to the market's price", async () => {
    const rig = await grantedRig({ notional: 100 })
    await expectRefused(rig, { price: "50", size: "2" }, forbiddenBy("notional"))
    await expectRefused(rig, { side: "sell", price: "95" }, forbiddenBy("notional"))
    expect(
      (await grantedRig({ notional: 201 }).then((other) => other.run(orderArgs({ price: "50", size: "2" })))).outcome,
    ).toBe("confirmed")
  })

  test("a builder dex that settles in another token is bounded by a plain number of that token", async () => {
    const rig = await grantedRig({ market: ["testnet/dex/abc"], notional: 101 })
    rig.fake.testnet
      .addToken({ name: "USDH", index: 360 })
      .addDex({ name: "abc", collateralToken: 360, markets: ["ONE"] })
    expect((await rig.run(orderArgs({ coin: "abc:ONE" }))).outcome).toBe("confirmed")
    const tight = await grantedRig({ notional: 100 })
    tight.fake.testnet
      .addToken({ name: "USDH", index: 360 })
      .addDex({ name: "abc", collateralToken: 360, markets: ["ONE"] })
    await expectRefused(tight, { coin: "abc:ONE" }, forbiddenBy("notional"))
  })
})

describe("the exposure bound", () => {
  const opened = (rig: OrderRig, input: Record<string, unknown>) =>
    rig.fake.testnet.account(OWNER).addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", ...input } as never)

  test("counts the positions on the order's dex and not another dex's, and the boundary is exact", async () => {
    for (const [exposure, covered] of [
      [1101, true],
      [1100, false],
    ] as const) {
      const rig = await grantedRig({ exposure })
      hold(rig, "BTC", "1000")
      hold(rig, "xyz:GOLD", "50000")
      if (covered) expect((await rig.run(orderArgs())).outcome).toBe("confirmed")
      else await expectRefused(rig, {}, forbiddenBy("exposure"))
    }
  })

  test("counts a resting order at the higher of its limit and its trigger, and not a reduce-only one", async () => {
    const rig = await grantedRig({ exposure: 200 + 130 + 101 })
    opened(rig, { size: "2" })
    opened(rig, { price: "100", trigger: { price: "130" } })
    opened(rig, { size: "50", reduceOnly: true })
    expect((await rig.run(orderArgs())).outcome).toBe("confirmed")
    opened(rig, { size: "1" })
    await expect(rig.run(orderArgs({ price: "99" }))).rejects.toMatchObject(forbiddenBy("exposure"))
    expect(rig.posts()).toHaveLength(1)
  })

  test("counts an order another client placed, and the order itself, in the bound's own unit", async () => {
    const rig = await grantedRig({ exposure: 500 })
    opened(rig, { size: "4", price: "100" })
    await expectRefused(rig, { size: "1", price: "100" }, forbiddenBy("exposure"))
    expect((await rig.run(orderArgs({ size: "0.9", price: "100" }))).outcome).toBe("confirmed")
  })
})

describe("a spot order", () => {
  test("is covered by a grant that sets only the market and the notional, and measured with a leverage of 1", async () => {
    const rig = await grantedRig({ market: ["testnet/spot"], notional: 15, leverage: 1 })
    expect((await rig.run(orderArgs(SPOT))).outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
    expect(infoTypes(rig).filter((type) => MEASURING_READS.includes(type ?? ""))).toEqual([])
  })

  test("is refused by a grant that sets exposure, however high", async () => {
    const rig = await grantedRig({ exposure: 1_000_000_000_000 })
    await expectRefused(rig, SPOT, forbiddenBy("exposure"))
  })

  test("a notional above the bound is refused as any order is", async () => {
    await expectRefused(await grantedRig({ notional: 14 }), SPOT, forbiddenBy("notional"))
  })
})

describe("an order that cannot be measured", () => {
  const failures: [string, string, object][] = MEASURING_READS.flatMap((type): [string, string, object][] => [
    [`${type} down`, type, { status: 500, body: null }],
    [`${type} rate limited`, type, { status: 429 }],
    [`${type} of the wrong shape`, type, { json: { unexpected: true } }],
  ])

  test.each(failures)(
    "%s: a grant that sets a bound refuses it, and nothing is posted",
    async (_what, type, answer) => {
      const rig = await grantedRig({ market: ["testnet"], notional: 1_000_000 })
      rig.fake.inject("testnet", type as string, answer as never)
      const error = await rig.invoke(orderArgs()).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: "forbidden", details: { reason: "bound" } })
      expect((error as { details: { bound?: string } }).details.bound).toBeUndefined()
      expect(rig.posts()).toEqual([])
      expect(await rig.rows()).toEqual([])
    },
  )

  test.each(MEASURING_READS)(
    "%s down: a grant with no bound at all still covers the call, which reads none of it",
    async (type) => {
      const rig = await grantedRig({})
      rig.fake.inject("testnet", type, { status: 500, body: null })
      expect((await rig.run(orderArgs())).outcome).toBe("confirmed")
      expect(rig.posts()).toHaveLength(1)
    },
  )
})

describe("an order that no grant covers, and one that needs none", () => {
  test("with no grant it is forbidden, and nothing is posted", async () => {
    await expectRefused(await grantedRig(null), {}, { code: "forbidden", details: { reason: "no_grant" } })
  })

  test("with no one unable to be asked it makes no measuring read, and the person is asked as before", async () => {
    const rig = await grantedRig(null)
    const asked: string[] = []
    rig.ctx = {
      ...rig.ctx,
      grants: { ...rig.ctx.grants!, unattended: false },
      confirm: async ({ message }) => {
        asked.push(message)
        return true
      },
    }
    expect((await rig.run(orderArgs())).outcome).toBe("confirmed")
    expect(asked).toHaveLength(1)
    expect(infoTypes(rig).filter((type) => MEASURING_READS.includes(type ?? ""))).toEqual([])
    expect(rig.posts()).toHaveLength(1)
  })
})
