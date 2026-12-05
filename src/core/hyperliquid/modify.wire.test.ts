import { afterEach, describe, expect, test } from "bun:test"
import { effectOf } from "./effect"
import { buildModify } from "./modify.build"
import {
  CLOID_1,
  CLOID_2,
  CLOID_GOLD,
  OID_1,
  OID_2,
  OID_GOLD,
  OID_REDUCE,
  OID_SPOT,
  cleanModifyRigs,
  makeModifyRig,
  modifyArgs,
} from "./modify.testing"
import { cloidOf } from "./order.cloid"
import { postedAction } from "./order.testing"
import { venueEnv } from "./write"
import { OWNER } from "./write.fixtures"

afterEach(cleanModifyRigs)

type Posted = { modifies: { oid: number | string; order: Record<string, unknown> }[] }

const posted = (rig: ReturnType<typeof makeModifyRig>, place = 0) =>
  postedAction(rig, place) as unknown as Posted & { type: string }

describe("what a modify signs", () => {
  test("a plain buy keeps its side and time in force, and the new order carries the client id of the first place", async () => {
    const rig = makeModifyRig()
    await rig.invoke(modifyArgs())
    expect(posted(rig)).toEqual({
      type: "batchModify",
      modifies: [
        {
          oid: OID_1,
          order: {
            a: 0,
            b: true,
            p: "99",
            s: "1",
            r: false,
            t: { limit: { tif: "Gtc" } },
            c: cloidOf(OWNER, rig.clock.now, 0),
          },
        },
      ],
    })
  })

  test("a post-only sell keeps being a post-only sell", async () => {
    const rig = makeModifyRig()
    await rig.invoke(modifyArgs({ oid: OID_2, price: "201", size: "2" }))
    expect(posted(rig).modifies[0]).toMatchObject({
      oid: OID_2,
      order: { a: 0, b: false, p: "201", s: "2", r: false, t: { limit: { tif: "Alo" } } },
    })
  })

  test("a reduce-only order keeps its flag", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.account(OWNER).addPosition("BTC", { size: "2" })
    await rig.invoke(modifyArgs({ oid: OID_REDUCE, price: "160", size: "0.5" }))
    expect(posted(rig).modifies[0]?.order).toMatchObject({ b: false, p: "160", s: "0.5", r: true })
  })

  test("an order named by its client order id is named so on the wire, and the old id is not the new one", async () => {
    const rig = makeModifyRig()
    await rig.invoke(modifyArgs({ oid: undefined, cloid: CLOID_2, price: "201" }))
    const [modify] = posted(rig).modifies
    expect(modify?.oid).toBe(CLOID_2)
    expect(modify?.order.c).toBe(cloidOf(OWNER, rig.clock.now, 0))
    expect(modify?.order.c).not.toBe(CLOID_2)
  })

  test("a builder dex's perp is signed on the dex's own asset id", async () => {
    const rig = makeModifyRig()
    await rig.invoke(modifyArgs({ coin: "GOLD", dex: "xyz", oid: undefined, cloid: CLOID_GOLD, price: "99" }))
    expect(posted(rig).modifies[0]).toMatchObject({ oid: CLOID_GOLD, order: { a: 110000, b: true, p: "99" } })
    const other = makeModifyRig()
    await other.invoke(modifyArgs({ coin: "xyz:GOLD", oid: OID_GOLD, price: "98" }))
    expect(posted(other).modifies[0]).toMatchObject({ order: { a: 110000, p: "98" } })
  })

  test("a spot pair is signed on its own asset id, never reduce-only", async () => {
    const rig = makeModifyRig()
    await rig.invoke(modifyArgs({ coin: "@107", oid: OID_SPOT, price: "1.45", size: "10" }))
    expect(posted(rig).modifies[0]).toMatchObject({ order: { a: 10107, b: true, p: "1.45", s: "10", r: false } })
  })

  test("the row is a modify with the market's coin and the new size in its smallest units", async () => {
    const rig = makeModifyRig()
    await rig.invoke(modifyArgs({ size: "1.25" }))
    expect(await rig.rows()).toMatchObject([
      { family: "hyperliquid", chain: "testnet", kind: "modify", recipient: "BTC", amount: "12500", token: null },
    ])
  })
})

describe("what a modify does to the account's exposure", () => {
  test("is reduce for a reduce-only order on a perp, and increase for any other, a spot order and a smaller size included", async () => {
    const rig = makeModifyRig()
    const env = venueEnv("testnet", rig.ctx, { fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })
    const effect = async (changes: Record<string, unknown>) =>
      effectOf((await buildModify(rig.tool.input.parse(modifyArgs(changes)), env)).action)
    expect(await effect({ oid: OID_REDUCE, price: "160", size: "0.5" })).toBe("reduce")
    expect(await effect({ oid: OID_REDUCE, price: "150", size: "0.1" })).toBe("reduce")
    expect(await effect({})).toBe("increase")
    expect(await effect({ size: "0.5", price: "100" })).toBe("increase")
    expect(await effect({ coin: "@107", oid: OID_SPOT, price: "1.5", size: "10" })).toBe("increase")
    expect(await effect({ oid: undefined, cloid: CLOID_1 })).toBe("increase")
  })
})
