import { afterEach, describe, expect, test } from "bun:test"
import { invoke } from "../tool"
import { isoTimeMs } from "../time"
import { defineHyperliquidCancel } from "./cancel"
import { cloidOf } from "./order.cloid"
import { unknownNote } from "./order.result"
import { cleanOrderRigs, makeOrderRig, orderArgs, type OrderRig } from "./order.testing"
import type { FakeExchangeFault } from "./testing"
import { ACTION_VALIDITY_MS, CLOCK_SLACK_MS } from "./write.driver"
import { OWNER } from "./write.fixtures"

afterEach(cleanOrderRigs)

const unknown = { oid: null, filled_size: null, average_price: null, error: null, status: "unknown" }

const lookups = (rig: OrderRig) => rig.fake.requests.filter((request) => request.type === "orderStatus")

/** The note of an order that got no answer and was not found, for the order the rig's first row holds. */
async function noteOf(rig: OrderRig): Promise<string> {
  const nonce = Number((await rig.rows())[0]?.nonce)
  const expiry = nonce + ACTION_VALIDITY_MS
  return unknownNote(isoTimeMs(expiry), isoTimeMs(expiry + CLOCK_SLACK_MS))
}

describe("an order whose answer was lost after the venue took it", () => {
  test("is looked up once by its client order id, found, and its row settled confirmed; it is never posted again", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    const result = await rig.run(orderArgs())

    expect(result).toMatchObject({ outcome: "confirmed", note: null })
    expect(result.orders).toMatchObject([{ leg: "order", status: "open", oid: expect.any(Number), error: null }])
    expect(result.orders[0]?.cloid).toBe(cloidOf(OWNER, rig.clock.now, 0))
    expect(await rig.rows()).toMatchObject([{ outcome: "confirmed", id: result.ledger_row }])
    expect(rig.posts()).toHaveLength(1)
    expect(lookups(rig).map((request) => (request.body as { oid: string }).oid)).toEqual([
      result.orders[0]?.cloid as string,
    ])
  })

  test("with legs: each is looked up too, and the one the venue does not know yet is unknown", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    const resting = await rig.run(orderArgs({ tp: "110", sl: "90" }))
    expect(resting.outcome).toBe("confirmed")
    expect(resting.orders.map((order) => [order.leg, order.status])).toEqual([
      ["order", "open"],
      ["tp", "unknown"],
      ["sl", "unknown"],
    ])
    expect(lookups(rig)).toHaveLength(3)

    rig.fake.testnet.exchange.inject("lost", { once: true })
    const filled = await rig.run(orderArgs({ price: "101", tp: "110" }))
    expect(filled.orders.map((order) => [order.leg, order.status])).toEqual([
      ["order", "filled"],
      ["tp", "open"],
    ])
    expect(await rig.rows()).toMatchObject([{ outcome: "confirmed" }, { outcome: "confirmed" }])
  })

  test("one whose lookup then fails is unknown with its row open, yet the next order finds it and settles it confirmed", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    rig.fake.inject("testnet", "orderStatus", { status: 500, body: null }, { once: true })
    const first = await rig.run(orderArgs())

    expect(first).toMatchObject({ outcome: "unknown", note: await noteOf(rig) })
    expect(first.orders).toMatchObject([{ ...unknown, cloid: cloidOf(OWNER, rig.clock.now, 0) }])
    expect(await rig.rows()).toMatchObject([{ outcome: "unknown" }])

    const second = await rig.run(orderArgs({ price: "99" }))
    expect(second.outcome).toBe("confirmed")
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["confirmed", "confirmed"])
    expect(rig.posts()).toHaveLength(2)
    expect(lookups(rig)).toHaveLength(2)
  })
})

describe("an order with no answer that the venue did not take", () => {
  const unanswered: [string, FakeExchangeFault, string][] = [
    ["a connection that failed before", "dropped", "unknown"],
    ["a 500", { status: 500, body: null }, "unknown"],
    ["a body that is not JSON", { status: 200, body: "<html>hi</html>" }, "unknown"],
    ["an answer that lists no statuses", { json: { status: "ok", response: { type: "default" } } }, "confirmed"],
  ]

  test.each(unanswered)(
    "%s is unknown: every order unknown, and the row as the driver settled it",
    async (_what, fault, rowOutcome) => {
      const rig = makeOrderRig()
      rig.fake.testnet.exchange.inject(fault)
      const result = await rig.run(orderArgs({ tp: "110" }))

      expect(result).toMatchObject({ outcome: "unknown", note: await noteOf(rig) })
      expect(result.orders).toMatchObject([
        { ...unknown, leg: "order" },
        { ...unknown, leg: "tp" },
      ])
      expect(result.expires_at).toBe(isoTimeMs(rig.clock.now + ACTION_VALIDITY_MS))
      expect(await rig.rows()).toMatchObject([{ outcome: rowOutcome, id: result.ledger_row }])
      expect(rig.posts()).toHaveLength(1)
      expect(lookups(rig)).toHaveLength(1)
    },
  )

  test("the note gives the expiry, says the next order is refused until then, and points to the orders read", async () => {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject("dropped")
    const { note, expires_at } = await rig.run(orderArgs())
    expect(note).toContain(expires_at)
    expect(note).toContain(isoTimeMs(rig.clock.now + ACTION_VALIDITY_MS + CLOCK_SLACK_MS))
    expect(note).toContain("The next order of this wallet on this network is refused until")
    expect(note).toContain("web3_hyperliquid_read (method orders)")
    expect(note).not.toMatch(/https?:|\.xyz/)
  })
})

describe("the next order after one that got no answer", () => {
  async function dropped(): Promise<OrderRig> {
    const rig = makeOrderRig()
    rig.fake.testnet.exchange.inject("dropped", { once: true })
    await rig.run(orderArgs())
    return rig
  }

  test("is stale before the earlier one's expiry and half a minute more: nothing is posted, and the hash and the time are named", async () => {
    const rig = await dropped()
    const [row] = await rig.rows()
    const retryAt = isoTimeMs(Number(row?.nonce) + ACTION_VALIDITY_MS + CLOCK_SLACK_MS)
    for (const elapsed of [0, 60_000, ACTION_VALIDITY_MS + CLOCK_SLACK_MS]) {
      rig.clock.now = Number(row?.nonce) + elapsed
      const error = await rig.run(orderArgs({ price: "99" })).catch((caught: unknown) => caught)
      const { message } = error as Error
      expect(error).toMatchObject({
        code: "stale",
        details: { ledger_row: row?.id, hash: row?.hash, try_again_after: retryAt },
      })
      expect(message).toContain(`Hyperliquid testnet (hash ${row?.hash})`)
      expect(message).toContain(`try again after ${retryAt}`)
    }
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ outcome: "unknown" }])
    expect(lookups(rig)).toHaveLength(1 + 3)
  })

  test("after that the old row is rejected and the new order posts, with a nonce above the old one's", async () => {
    const rig = await dropped()
    const [row] = await rig.rows()
    rig.clock.now = Number(row?.nonce) + ACTION_VALIDITY_MS + CLOCK_SLACK_MS + 1
    const result = await rig.run(orderArgs({ price: "99" }))

    expect(result.outcome).toBe("confirmed")
    const rows = await rig.rows()
    expect(rows.map((entry) => entry.outcome)).toEqual(["rejected", "confirmed"])
    expect(rows[0]?.note).toContain("expired")
    expect(Number(rows[1]?.nonce)).toBeGreaterThan(Number(row?.nonce))
    expect(rig.posts()).toHaveLength(2)
  })

  test("is held on its own network only: another network's order posts at once", async () => {
    const rig = await dropped()
    expect((await rig.run(orderArgs({ network: "mainnet" }))).outcome).toBe("confirmed")
  })

  test("when the lookup fails is that failure, and nothing is posted: a 429 is rate_limited", async () => {
    const rig = await dropped()
    rig.fake.inject("testnet", "orderStatus", { status: 429, headers: { "retry-after": "4" } }, { once: true })
    await expect(rig.run(orderArgs({ price: "99" }))).rejects.toMatchObject({ code: "rate_limited" })
    rig.fake.inject("testnet", "orderStatus", { status: 500, body: null }, { once: true })
    await expect(rig.run(orderArgs({ price: "99" }))).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ outcome: "unknown" }])
  })

  test("a cancel is never held back, and looks nothing up", async () => {
    const rig = await dropped()
    const before = lookups(rig).length
    const cancel = defineHyperliquidCancel({ fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })
    const result = await invoke(cancel, { network: "testnet", account: "main", coin: "BTC", oids: [1000] }, rig.ctx)

    expect(result.outcome).toBe("rejected")
    expect(lookups(rig)).toHaveLength(before)
    expect(rig.posts()).toHaveLength(2)
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["order", "unknown"],
      ["cancel", "rejected"],
    ])
  })
})
