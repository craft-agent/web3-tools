import { afterEach, describe, expect, test } from "bun:test"
import { invoke } from "../tool"
import { isoTimeMs } from "../time"
import { UNKNOWN_LEVERAGE_NOTE, unknownMarginNote } from "./leverage.result"
import {
  cleanLeverageRigs,
  leverageArgs,
  makeLeverageRig,
  marginArgs,
  marginOf,
  type LeverageRig,
} from "./leverage.testing"
import { defineHyperliquidOrder } from "./order"
import { orderArgs } from "./order.testing"
import { ACTION_VALIDITY_MS, CLOCK_SLACK_MS } from "./write.driver"
import { OWNER } from "./write.fixtures"

afterEach(cleanLeverageRigs)

const lookups = (rig: LeverageRig) => rig.fake.requests.filter((request) => request.type === "orderStatus")

/** An unanswered change: the venue's connection drops before it is applied, so the row stays unknown. */
async function dropped(args: Record<string, unknown>): Promise<LeverageRig> {
  const rig = makeLeverageRig()
  rig.fake.testnet.exchange.inject("dropped", { once: true })
  await rig.run(args)
  return rig
}

describe("a leverage change with no answer", () => {
  test("is unknown with its fixed note: one post, the row open, no lookup, and nothing is known of what is set", async () => {
    const rig = makeLeverageRig()
    rig.fake.testnet.exchange.inject("dropped")
    const result = await rig.run(leverageArgs())

    expect(result).toMatchObject({
      kind: "leverage",
      outcome: "unknown",
      note: UNKNOWN_LEVERAGE_NOTE,
      expires_at: isoTimeMs(rig.clock.now + ACTION_VALIDITY_MS),
    })
    expect(UNKNOWN_LEVERAGE_NOTE).toContain("Setting it again is harmless")
    expect(UNKNOWN_LEVERAGE_NOTE).toContain("web3_hyperliquid_read (method account)")
    expect(await rig.rows()).toMatchObject([{ kind: "leverage", outcome: "unknown", id: result.ledger_row }])
    expect(rig.posts()).toHaveLength(1)
    expect(lookups(rig)).toEqual([])
  })

  test("a lost answer of an applied change is the same: nothing in the reply says it was taken", async () => {
    const rig = makeLeverageRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    const result = await rig.run(leverageArgs({ leverage: 6 }))
    expect(result.outcome).toBe("unknown")
    expect((rig.fake.testnet.account(OWNER).activeAssetAnswer("BTC") as { leverage: unknown }).leverage).toEqual({
      type: "cross",
      value: 6,
    })
  })

  test("a reply of another shape and a server error leave it unknown, and so does an answer that lists orders", async () => {
    const orders = { json: { status: "ok", response: { type: "order", data: { statuses: ["success"] } } } }
    for (const fault of [{ json: { status: "weird" } }, { status: 500 }, orders] as const) {
      const rig = makeLeverageRig()
      rig.fake.testnet.exchange.inject(fault, { once: true })
      expect((await rig.run(leverageArgs())).outcome).toBe("unknown")
      expect(rig.posts()).toHaveLength(1)
    }
  })

  test("holds nothing: a second leverage change, and a margin change, post at once", async () => {
    const rig = await dropped(leverageArgs())
    expect((await rig.run(leverageArgs({ leverage: 6 }))).outcome).toBe("confirmed")
    expect((await rig.run(marginArgs())).outcome).toBe("confirmed")
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["leverage", "unknown"],
      ["leverage", "confirmed"],
      ["margin", "confirmed"],
    ])
    expect(rig.posts()).toHaveLength(3)
  })
})

describe("a margin change with no answer", () => {
  test("is unknown, with the time it may still be taken until, the time the next one waits for, and what to read", async () => {
    const rig = makeLeverageRig()
    rig.fake.testnet.exchange.inject("dropped")
    const result = await rig.run(marginArgs())

    const expiry = rig.clock.now + ACTION_VALIDITY_MS
    expect(result).toMatchObject({
      kind: "margin",
      outcome: "unknown",
      expires_at: isoTimeMs(expiry),
      note: unknownMarginNote(isoTimeMs(expiry), isoTimeMs(expiry + CLOCK_SLACK_MS)),
    })
    expect(result.note).toContain(`may still be taken until ${isoTimeMs(expiry)}`)
    expect(result.note).toContain(`refused until ${isoTimeMs(expiry + CLOCK_SLACK_MS)}`)
    expect(result.note).toContain("web3_hyperliquid_read (method account)")
    expect(await rig.rows()).toMatchObject([{ kind: "margin", outcome: "unknown", id: result.ledger_row }])
    expect(rig.posts()).toHaveLength(1)
    expect(lookups(rig)).toEqual([])
    expect(marginOf(rig, "ETH")).toBe("50.0")
  })

  test("holds the next margin change until its expiry and half a minute more: stale, naming the network, the hash and the time", async () => {
    const rig = await dropped(marginArgs())
    const [row] = await rig.rows()
    const retryAt = isoTimeMs(Number(row?.nonce) + ACTION_VALIDITY_MS + CLOCK_SLACK_MS)
    for (const elapsed of [0, 60_000, ACTION_VALIDITY_MS + CLOCK_SLACK_MS]) {
      rig.clock.now = Number(row?.nonce) + elapsed
      for (const args of [marginArgs(), marginArgs({ coin: "xyz:GOLD", direction: "remove" })]) {
        const error = await rig.run(args).catch((caught: unknown) => caught)
        expect(error).toMatchObject({
          code: "stale",
          details: { ledger_row: row?.id, hash: row?.hash, try_again_after: retryAt },
        })
        expect((error as Error).message).toContain(`Hyperliquid testnet (hash ${row?.hash})`)
        expect((error as Error).message).toContain(`try again after ${retryAt}`)
      }
    }
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ outcome: "unknown" }])
  })

  test("after that the next one posts, with a nonce above the old one's, and the old row is left unknown", async () => {
    const rig = await dropped(marginArgs())
    const [row] = await rig.rows()
    rig.clock.now = Number(row?.nonce) + ACTION_VALIDITY_MS + CLOCK_SLACK_MS + 1
    expect((await rig.run(marginArgs())).outcome).toBe("confirmed")

    const rows = await rig.rows()
    expect(rows.map((entry) => entry.outcome)).toEqual(["unknown", "confirmed"])
    expect(Number(rows[1]?.nonce)).toBeGreaterThan(Number(row?.nonce))
    expect(lookups(rig)).toEqual([])
    expect(marginOf(rig, "ETH")).toBe("60")

    expect((await rig.run(marginArgs())).outcome).toBe("confirmed")
    expect((await rig.rows()).map((entry) => entry.outcome)).toEqual(["unknown", "confirmed", "confirmed"])
  })

  test("is held by nothing but margin changes of this wallet on this network", async () => {
    const rig = makeLeverageRig()
    rig.fake.mainnet.exchange.inject("dropped", { once: true })
    await rig.run(marginArgs({ network: "mainnet" }))
    expect((await rig.run(marginArgs())).outcome).toBe("confirmed")

    const other = makeLeverageRig()
    other.fake.testnet.exchange.inject("dropped", { once: true })
    await other.run(marginArgs())
    const [row] = await other.rows()
    other.clock.now = Number(row?.nonce) + 1
    await expect(other.run(marginArgs({ network: "mainnet" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })
})

describe("what an unanswered change and an unanswered order do to each other", () => {
  const deps = (rig: LeverageRig) => ({ fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })
  const placeOrder = (rig: LeverageRig) => invoke(defineHyperliquidOrder(deps(rig)), orderArgs(), rig.ctx)

  test("an order is held by neither, and looks neither up", async () => {
    for (const args of [leverageArgs(), marginArgs()]) {
      const rig = await dropped(args)
      expect((await placeOrder(rig)).outcome).toBe("confirmed")
      expect(lookups(rig)).toEqual([])
      expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
        [String(args.kind), "unknown"],
        ["order", "confirmed"],
      ])
    }
  })

  test("neither is held by an unanswered order, and neither looks it up", async () => {
    for (const args of [leverageArgs(), marginArgs()]) {
      const rig = makeLeverageRig()
      rig.fake.testnet.exchange.inject("dropped", { once: true })
      expect((await placeOrder(rig)).outcome).toBe("unknown")
      const before = lookups(rig).length

      expect((await rig.run(args)).outcome).toBe("confirmed")
      expect(lookups(rig)).toHaveLength(before)
      expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
        ["order", "unknown"],
        [String(args.kind), "confirmed"],
      ])
    }
  })

  test("an unanswered order still holds the next order, and an unanswered margin change still holds the next margin change", async () => {
    const rig = makeLeverageRig()
    rig.fake.testnet.exchange.inject("dropped", { once: true })
    await placeOrder(rig)
    await rig.run(marginArgs())
    await expect(placeOrder(rig)).rejects.toMatchObject({ code: "stale" })

    const held = await dropped(marginArgs())
    await expect(held.run(marginArgs())).rejects.toMatchObject({ code: "stale" })
  })
})
