import { afterEach, describe, expect, test } from "bun:test"
import { readUsage } from "../grant/usage"
import { OID_REDUCE, OID_SPOT, makeModifyRig, modifyArgs, type ModifyRig } from "./modify.testing"
import { MEASURING_READS, cleanGrantRigs, grantTo, infoTypes } from "./order.grants.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanGrantRigs)

const forbiddenBy = (bound: string) => ({ code: "forbidden", details: { reason: "bound", bound } })
const REDUCE = { oid: OID_REDUCE, price: "140", size: "0.5" }
const SPOT = { coin: "@107", oid: OID_SPOT, price: "1.45", size: "10" }

const granted = (bounds: Record<string, unknown> | null) => grantTo(makeModifyRig(), bounds as never)

/** The call is refused whichever way it comes (the approval flow, or a bare call), and nothing is posted or recorded. */
async function expectRefused(rig: ModifyRig, changes: Record<string, unknown>, refusal: object): Promise<void> {
  for (const call of [() => rig.run(modifyArgs(changes)), () => rig.invoke(modifyArgs(changes))]) {
    await expect(call()).rejects.toMatchObject(refusal)
  }
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

describe("web3_hyperliquid_modify under a grant that sets every bound", () => {
  const all = { market: ["testnet/perp/BTC"], notional: 101, increase: true, leverage: 20, exposure: 301 }

  test("a modify inside them runs and posts once; the ledger and the grant's usage record it", async () => {
    const rig = await granted(all)
    const result = await rig.run(modifyArgs())

    expect(result.outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ kind: "modify", outcome: "confirmed", id: result.ledger_row }])
    const { grants } = rig.ctx
    const usage = await readUsage({ dir: grants!.dir, key: grants!.key })
    expect(usage).toMatchObject([
      {
        kind: "start",
        grant: "g1",
        tool: "web3_hyperliquid_modify",
        measure: { market: "testnet/perp/BTC", notional: 101, increase: true, leverage: 20, exposure: 301 },
      },
      { kind: "end", outcome: "ok" },
    ])
  })

  test.each([
    ["a market the path does not cover", "market", { market: ["testnet/perp/ETH"] }],
    ["a notional one unit over", "notional", { notional: 100 }],
    ["a leverage above", "leverage", { leverage: 19 }],
    ["an exposure one unit over", "exposure", { exposure: 300 }],
  ])("%s is forbidden, and nothing is posted", async (_what, bound, limits) => {
    await expectRefused(await granted({ ...all, ...limits }), {}, forbiddenBy(bound))
  })
})

describe("the increase bound", () => {
  test("a grant that sets it to false covers a modify of a reduce-only order, which runs", async () => {
    const rig = await granted({ increase: false })
    rig.fake.testnet.account(OWNER).addPosition("BTC", { size: "2" })
    const result = await rig.run(modifyArgs(REDUCE))
    expect(result.outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
  })

  test("and refuses a modify of a plain order, a smaller size included, a spot order too", async () => {
    const rig = await granted({ increase: false })
    await expectRefused(rig, {}, forbiddenBy("increase"))
    await expectRefused(rig, { price: "100", size: "0.5" }, forbiddenBy("increase"))
    await expectRefused(rig, SPOT, forbiddenBy("increase"))
  })

  test("a grant that sets it to true, or leaves it out, covers both", async () => {
    for (const bounds of [{ increase: true }, {}]) {
      const rig = await granted(bounds)
      rig.fake.testnet.account(OWNER).addPosition("BTC", { size: "2" })
      expect((await rig.run(modifyArgs())).outcome).toBe("confirmed")
      expect((await rig.run(modifyArgs({ ...REDUCE }))).outcome).toBe("confirmed")
    }
  })

  test("a reduce-only order on a perp stays inside a grant that bounds exposure at what the account holds", async () => {
    const rig = await granted({ increase: false, exposure: 300, notional: 71 })
    rig.fake.testnet.account(OWNER).addPosition("BTC", { size: "2", value: "0" })
    expect((await rig.run(modifyArgs(REDUCE))).outcome).toBe("confirmed")
  })
})

describe("a spot order", () => {
  test("is covered by a grant that sets only the market, the notional and the leverage, and reads nothing of the account", async () => {
    const rig = await granted({ market: ["testnet/spot"], notional: 15, leverage: 1 })
    expect((await rig.run(modifyArgs(SPOT))).outcome).toBe("confirmed")
    expect(infoTypes(rig).filter((type) => MEASURING_READS.includes(type ?? ""))).toEqual([])
  })

  test("is refused by a grant that sets exposure, however high", async () => {
    await expectRefused(await granted({ exposure: 1_000_000_000_000 }), SPOT, forbiddenBy("exposure"))
  })
})

describe("a modify that cannot be measured, and one that no grant covers", () => {
  test.each(MEASURING_READS)("%s down: a grant that sets a bound refuses it, and nothing is posted", async (type) => {
    const rig = await granted({ market: ["testnet"], notional: 1_000_000 })
    rig.fake.inject("testnet", type, { status: 500, body: null })
    const error = await rig.invoke(modifyArgs()).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: "forbidden", details: { reason: "bound" } })
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("with no grant it is forbidden, and nothing is posted", async () => {
    await expectRefused(await granted(null), {}, { code: "forbidden", details: { reason: "no_grant" } })
  })
})
