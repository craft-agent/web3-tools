import { afterEach, describe, expect, test } from "bun:test"
import { withLedger } from "../ledger/store"
import { hashOf } from "../ledger/testing"
import type { NewLedgerRow } from "../ledger/rows"
import { invoke } from "../tool"
import { isoTimeMs } from "../time"
import { defineHyperliquidCancel } from "./cancel"
import { defineHyperliquidOrder } from "./order"
import { cloidOf } from "./order.cloid"
import { unknownNote } from "./order.result"
import { cleanReduceRigs, makeReduceRig, reduceArgs, tpslArgs, type ReduceRig } from "./reduce.testing"
import { ACTION_VALIDITY_MS, CLOCK_SLACK_MS } from "./write.driver"
import { OWNER } from "./write.fixtures"

afterEach(cleanReduceRigs)

const unknown = { oid: null, filled_size: null, average_price: null, error: null, status: "unknown" }

const lookups = (rig: ReduceRig) => rig.fake.requests.filter((request) => request.type === "orderStatus")
const deps = (rig: ReduceRig) => ({ fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })

describe("a reduce whose answer was lost after the venue took it", () => {
  test("is looked up once by its client order id, found, and its row settled confirmed; it is never posted again", async () => {
    const rig = makeReduceRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    const result = await rig.run(reduceArgs())

    expect(result).toMatchObject({ outcome: "confirmed", note: null })
    expect(result.orders).toMatchObject([{ leg: "order", status: "filled", oid: expect.any(Number), error: null }])
    expect(result.orders[0]?.cloid).toBe(cloidOf(OWNER, rig.clock.now, 0))
    expect(await rig.rows()).toMatchObject([{ kind: "reduce", outcome: "confirmed", id: result.ledger_row }])
    expect(rig.posts()).toHaveLength(1)
    expect(lookups(rig).map((request) => (request.body as { oid: string }).oid)).toEqual([result.orders[0]?.cloid])
  })

  test("a take-profit and stop-loss are each looked up, and found as the trigger orders they are", async () => {
    const rig = makeReduceRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    const result = await rig.run(tpslArgs())
    expect(result.outcome).toBe("confirmed")
    expect(result.orders.map((order) => [order.leg, order.status])).toEqual([
      ["tp", "open"],
      ["sl", "open"],
    ])
    expect(lookups(rig)).toHaveLength(2)
  })
})

describe("a reduce with no answer that the venue did not take", () => {
  test("is unknown: every order unknown with its place's id, the row open, one post and one lookup", async () => {
    const rig = makeReduceRig()
    rig.fake.testnet.exchange.inject("dropped")
    const result = await rig.run(tpslArgs())

    const expiry = rig.clock.now + ACTION_VALIDITY_MS
    expect(result).toMatchObject({
      outcome: "unknown",
      note: unknownNote(isoTimeMs(expiry), isoTimeMs(expiry + CLOCK_SLACK_MS)),
      expires_at: isoTimeMs(expiry),
    })
    expect(result.orders).toMatchObject([
      { ...unknown, leg: "tp", cloid: cloidOf(OWNER, rig.clock.now, 0) },
      { ...unknown, leg: "sl", cloid: cloidOf(OWNER, rig.clock.now, 1) },
    ])
    expect(await rig.rows()).toMatchObject([{ kind: "reduce", outcome: "unknown", id: result.ledger_row }])
    expect(rig.posts()).toHaveLength(1)
    expect(lookups(rig)).toHaveLength(1)
  })
})

describe("what an unanswered reduce holds back", () => {
  async function dropped(): Promise<ReduceRig> {
    const rig = makeReduceRig()
    rig.fake.testnet.exchange.inject("dropped", { once: true })
    await rig.run(reduceArgs({ size: "0.5" }))
    return rig
  }

  test("a second reduce is stale before the earlier one's expiry and half a minute more: nothing is posted, and the hash and the time are named", async () => {
    const rig = await dropped()
    const [row] = await rig.rows()
    const retryAt = isoTimeMs(Number(row?.nonce) + ACTION_VALIDITY_MS + CLOCK_SLACK_MS)
    for (const elapsed of [0, 60_000, ACTION_VALIDITY_MS + CLOCK_SLACK_MS]) {
      rig.clock.now = Number(row?.nonce) + elapsed
      const error = await rig.run(reduceArgs({ size: "0.5" })).catch((caught: unknown) => caught)
      expect(error).toMatchObject({
        code: "stale",
        details: { ledger_row: row?.id, hash: row?.hash, try_again_after: retryAt },
      })
      expect((error as Error).message).toContain(`Hyperliquid testnet (hash ${row?.hash})`)
    }
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ outcome: "unknown" }])
  })

  test("an order is held back by it, and a cancel is not", async () => {
    const rig = await dropped()
    const order = defineHyperliquidOrder(deps(rig))
    const placed = {
      network: "testnet",
      account: "main",
      coin: "BTC",
      side: "buy",
      type: "limit",
      size: "1",
      price: "99",
    }
    await expect(invoke(order, placed, rig.ctx)).rejects.toMatchObject({ code: "stale" })
    const before = lookups(rig).length

    const cancel = defineHyperliquidCancel(deps(rig))
    const result = await invoke(cancel, { network: "testnet", account: "main", coin: "BTC", oids: [1000] }, rig.ctx)
    expect(result.outcome).toBe("rejected")
    expect(lookups(rig)).toHaveLength(before)
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["reduce", "unknown"],
      ["cancel", "rejected"],
    ])
  })

  test("after the expiry and the slack the old row is rejected and the new reduce posts, with a nonce above the old one's", async () => {
    const rig = await dropped()
    const [row] = await rig.rows()
    rig.clock.now = Number(row?.nonce) + ACTION_VALIDITY_MS + CLOCK_SLACK_MS + 1
    expect((await rig.run(reduceArgs({ size: "0.5" }))).outcome).toBe("confirmed")

    const rows = await rig.rows()
    expect(rows.map((entry) => entry.outcome)).toEqual(["rejected", "confirmed"])
    expect(rows[0]?.note).toContain("expired")
    expect(Number(rows[1]?.nonce)).toBeGreaterThan(Number(row?.nonce))
  })

  test("a reduce the venue did take is found by the next write, which settles it confirmed and posts", async () => {
    const rig = makeReduceRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    rig.fake.inject("testnet", "orderStatus", { status: 500, body: null }, { once: true })
    const first = await rig.run(reduceArgs({ size: "0.5" }))
    expect(first.outcome).toBe("unknown")

    expect((await rig.run(reduceArgs({ size: "0.5" }))).outcome).toBe("confirmed")
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["confirmed", "confirmed"])
    expect(rig.posts()).toHaveLength(2)
  })
})

describe("the open rows a reduce settles before it posts", () => {
  const MINUTE_MS = 60_000

  function earlier(n: number, nonce: number, kind: string): NewLedgerRow {
    return {
      family: "hyperliquid",
      chain: "testnet",
      sender: OWNER,
      recipient: "BTC",
      kind,
      token: null,
      amount: "10000",
      hash: hashOf(n),
      nonce: String(nonce),
      last_valid_height: null,
    }
  }

  test("the rows of an order, a reduce and a modify are looked up by their first client id, and a cancel's is not", async () => {
    const rig = makeReduceRig()
    const now = rig.clock.now
    const kinds = ["order", "reduce", "modify", "cancel"]
    await withLedger(
      rig.stateDir,
      () => now,
      async (ledger) => {
        for (const [place, kind] of kinds.entries())
          await ledger.add(earlier(place + 1, now - (5 - place) * MINUTE_MS, kind))
      },
    )
    const result = await rig.run(reduceArgs({ size: "0.5" }))

    expect(result.outcome).toBe("confirmed")
    expect(lookups(rig).map((request) => (request.body as { oid: string }).oid)).toEqual(
      [0, 1, 2].map((place) => cloidOf(OWNER, now - (5 - place) * MINUTE_MS, 0)),
    )
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["order", "rejected"],
      ["reduce", "rejected"],
      ["modify", "rejected"],
      ["cancel", "unknown"],
      ["reduce", "confirmed"],
    ])
  })
})
