import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Grant } from "../grant/model"
import { addGrant } from "../grant/store"
import { addMarkets } from "./cancel.fixtures"
import { cancelArgs, cleanCancelRigs, makeCancelRig, type CancelRig } from "./cancel.testing"
import { OWNER } from "./write.fixtures"

const KEY = Buffer.alloc(32, 7)
const NOW = new Date("2026-06-01T12:00:00Z")

let base: string
let rig: CancelRig

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "cancel-grants-"))
  rig = makeCancelRig()
  addMarkets(rig)
  rig.ctx = { ...rig.ctx, grants: { unattended: true, dir: join(base, "grants"), key: KEY, now: () => NOW } }
})

afterEach(async () => {
  cleanCancelRigs()
  await rm(base, { recursive: true, force: true })
})

function grant(overrides: Partial<Grant> = {}): Grant {
  return {
    id: "g1",
    tool: "web3_hyperliquid_cancel",
    targets: ["*"],
    bounds: { market: ["testnet/perp/BTC"] },
    rate: null,
    created_at: "2026-05-31T12:00:00Z",
    expires_at: "2026-06-30T12:00:00Z",
    reason: "stop my own bot's orders",
    ...overrides,
  }
}

async function grantContext() {
  const { grants } = rig.ctx
  if (!grants) throw new Error("no grant context")
  return grants
}

describe("web3_hyperliquid_cancel while no one can be asked", () => {
  test("runs under a grant whose market bound covers the market, by the approval flow and by a bare call", async () => {
    await addGrant(await grantContext(), grant())
    expect((await rig.run(cancelArgs({ oids: [1001] }))).outcome).toBe("confirmed")
    expect((await rig.invoke(cancelArgs({ oids: [1002] }))).outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(2)
  })

  test("a grant over the network, or over every perp, covers it too", async () => {
    for (const market of ["testnet", "testnet/perp"]) {
      await addGrant(await grantContext(), grant({ id: market.replaceAll("/", "_"), bounds: { market: [market] } }))
    }
    expect((await rig.run(cancelArgs())).outcome).toBe("confirmed")
  })

  test("a grant over a builder dex covers its markets and no spot pair, and the call outside it is forbidden", async () => {
    await addGrant(await grantContext(), grant({ bounds: { market: ["testnet/dex/xyz"] } }))
    expect((await rig.run(cancelArgs({ coin: "xyz:GOLD", oids: [3001] }))).outcome).toBe("confirmed")
    const outside = await rig.run(cancelArgs({ coin: "@107", oids: [3002] })).catch((caught: unknown) => caught)
    expect(outside).toMatchObject({ code: "forbidden", details: { reason: "bound", bound: "market" } })
    expect(rig.posts()).toHaveLength(1)
  })

  test("a market outside the grant's bound is forbidden, posts nothing and writes no row", async () => {
    await addGrant(await grantContext(), grant({ bounds: { market: ["testnet/perp/ETH", "mainnet"] } }))
    for (const call of [() => rig.run(cancelArgs()), () => rig.invoke(cancelArgs())]) {
      await expect(call()).rejects.toMatchObject({ code: "forbidden", details: { reason: "bound", bound: "market" } })
    }
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("with no grant at all it is forbidden, and the venue is asked nothing about an order", async () => {
    for (const call of [() => rig.run(cancelArgs()), () => rig.invoke(cancelArgs())]) {
      await expect(call()).rejects.toMatchObject({ code: "forbidden", details: { reason: "no_grant" } })
    }
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("a grant that names its targets covers that wallet on that market only", async () => {
    const targets = [`account:testnet/${OWNER}`, "market:testnet/perp/BTC"]
    await addGrant(await grantContext(), grant({ bounds: {}, targets }))
    expect((await rig.run(cancelArgs())).outcome).toBe("confirmed")
    await expect(rig.run(cancelArgs({ coin: "ETH" }))).rejects.toMatchObject({
      code: "forbidden",
      details: { reason: "target" },
    })
    await expect(rig.run(cancelArgs({ account: "savings" }))).rejects.toMatchObject({
      code: "forbidden",
      details: { reason: "target" },
    })
    expect(rig.posts()).toHaveLength(1)
  })

  test("a grant's rate counts the call whether it succeeds or not", async () => {
    await addGrant(await grantContext(), grant({ rate: 1 }))
    expect((await rig.run(cancelArgs({ oids: [4040] }))).outcome).toBe("rejected")
    await expect(rig.run(cancelArgs())).rejects.toMatchObject({ code: "forbidden", details: { reason: "rate" } })
    expect(rig.posts()).toHaveLength(1)
  })
})
