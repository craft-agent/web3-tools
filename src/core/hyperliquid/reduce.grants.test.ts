import { afterEach, describe, expect, test } from "bun:test"
import { readUsage } from "../grant/usage"
import { invoke } from "../tool"
import { defineHyperliquidOrder } from "./order"
import { cleanGrantRigs, grantTo } from "./order.grants.testing"
import { orderArgs } from "./order.testing"
import { makeReduceRig, reduceArgs, tpslArgs, type ReduceRig } from "./reduce.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanGrantRigs)

const forbiddenBy = (bound: string) => ({ code: "forbidden", details: { reason: "bound", bound } })

/** The call is refused whichever way it comes (the approval flow, or a bare call), and nothing is posted or recorded. */
async function expectRefused(rig: ReduceRig, args: Record<string, unknown>, refusal: object): Promise<void> {
  for (const call of [() => rig.run(args), () => rig.invoke(args)]) {
    await expect(call()).rejects.toMatchObject(refusal)
  }
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

const granted = (bounds: Record<string, unknown> | null) => grantTo(makeReduceRig(), bounds as never)

describe("web3_hyperliquid_reduce under a grant that sets both bounds", () => {
  const all = { market: ["testnet/perp/BTC"], notional: 101 }

  test("a reduce inside them runs and posts once; the ledger and the grant's usage record it", async () => {
    const rig = await granted(all)
    const result = await rig.run(reduceArgs())

    expect(result.outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ kind: "reduce", outcome: "confirmed", id: result.ledger_row }])
    const { grants } = rig.ctx
    const usage = await readUsage({ dir: grants!.dir, key: grants!.key })
    expect(usage).toMatchObject([
      {
        kind: "start",
        grant: "g1",
        tool: "web3_hyperliquid_reduce",
        measure: { market: "testnet/perp/BTC", notional: 101 },
      },
      { kind: "end", outcome: "ok" },
    ])
  })

  test.each([
    ["a market the path does not cover", "market", { market: ["testnet/perp/ETH"] }, reduceArgs()],
    ["a market of another network", "market", { market: ["mainnet"] }, reduceArgs()],
    ["a notional one unit over", "notional", { notional: 100 }, reduceArgs()],
    ["a take-profit and stop-loss whose higher trigger is over", "notional", { notional: 219 }, tpslArgs()],
  ])("%s is forbidden, and nothing is posted", async (_what, bound, limits, args) => {
    const rig = await granted({ ...all, ...limits })
    await expectRefused(rig, args, forbiddenBy(bound))
  })

  test("a take-profit and stop-loss at the bound, a builder dex's perp under its dex's path, are covered", async () => {
    const rig = await granted({ market: ["testnet/perp", "testnet/dex/xyz"], notional: 220 })
    expect((await rig.run(tpslArgs())).outcome).toBe("confirmed")
    expect((await rig.run(reduceArgs({ coin: "xyz:GOLD", size: "1.5" }))).outcome).toBe("confirmed")
  })
})

describe("what a grant over the reduce tool delegates", () => {
  test("with no grant at all it is forbidden, and nothing is posted", async () => {
    await expectRefused(await granted(null), reduceArgs(), { code: "forbidden", details: { reason: "no_grant" } })
  })

  test("a grant that sets no bound covers every reduce on its targets, and one that names only the wallet and the market covers only them", async () => {
    const rig = await granted({})
    expect((await rig.run(reduceArgs({ size: "0.5" }))).outcome).toBe("confirmed")
    const narrow = await grantTo(
      makeReduceRig(),
      {},
      { targets: [`account:testnet/${OWNER}`, "market:testnet/perp/BTC"] },
    )
    expect((await narrow.run(reduceArgs({ size: "0.5" }))).outcome).toBe("confirmed")
    await expect(narrow.run(reduceArgs({ coin: "ETH", side: "buy", size: "1", price: "101" }))).rejects.toMatchObject({
      code: "forbidden",
      details: { reason: "target" },
    })
  })

  test("it does not delegate the order tool: a grant over the reduce covers no order, whatever it sets", async () => {
    const rig = await granted({ market: ["testnet"], notional: 1_000_000 })
    const order = defineHyperliquidOrder({ fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })
    await expect(invoke(order, orderArgs(), rig.ctx)).rejects.toMatchObject({
      code: "forbidden",
      details: { reason: "no_grant" },
    })
    expect(rig.posts()).toEqual([])
  })

  test("a position that cannot be read fails the call before the grant is asked, and nothing is posted", async () => {
    const rig = await granted({ market: ["testnet"], notional: 1_000_000 })
    rig.fake.inject("testnet", "clearinghouseState", { status: 500, body: null })
    await expect(rig.invoke(reduceArgs())).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })
})
