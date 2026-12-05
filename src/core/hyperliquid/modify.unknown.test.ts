import { afterEach, describe, expect, test } from "bun:test"
import { withLedger } from "../ledger/store"
import { hashOf } from "../ledger/testing"
import type { NewLedgerRow } from "../ledger/rows"
import { invoke } from "../tool"
import { isoTimeMs } from "../time"
import { defineHyperliquidCancel } from "./cancel"
import { defineHyperliquidReduce } from "./reduce"
import { cleanModifyRigs, makeModifyRig, modifyArgs, OID_1, type ModifyRig } from "./modify.testing"
import { defineHyperliquidOrder } from "./order"
import { cloidOf } from "./order.cloid"
import { unknownNote } from "./order.result"
import { orderArgs } from "./order.testing"
import { reduceArgs } from "./reduce.testing"
import { ACTION_VALIDITY_MS, CLOCK_SLACK_MS } from "./write.driver"
import { OWNER } from "./write.fixtures"

afterEach(cleanModifyRigs)

const unknown = { oid: null, filled_size: null, average_price: null, error: null, status: "unknown" }

const lookups = (rig: ModifyRig) => rig.fake.requests.filter((request) => request.type === "orderStatus")
const deps = (rig: ModifyRig) => ({ fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })

describe("a modify whose answer was lost after the venue took it", () => {
  test("the new client order id is looked up once, found, and the row settled confirmed; it is never posted again", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    const before = lookups(rig).length
    const result = await rig.run(modifyArgs())

    expect(result).toMatchObject({ outcome: "confirmed", note: null, replaced: { oid: OID_1 } })
    expect(result.orders).toMatchObject([{ leg: "order", status: "open", oid: expect.any(Number), error: null }])
    expect(result.orders[0]?.cloid).toBe(cloidOf(OWNER, rig.clock.now, 0))
    expect(await rig.rows()).toMatchObject([{ kind: "modify", outcome: "confirmed", id: result.ledger_row }])
    expect(rig.posts()).toHaveLength(1)
    const asked = lookups(rig)
      .slice(before)
      .map((request) => (request.body as { oid: string | number }).oid)
    expect(asked.filter((id) => id === result.orders[0]?.cloid)).toHaveLength(1)
  })
})

describe("a modify with no answer that the venue did not take", () => {
  test("is unknown: the order unknown with its id, the row open, one post, and a note with the expiry", async () => {
    const rig = makeModifyRig()
    rig.fake.testnet.exchange.inject("dropped")
    const result = await rig.run(modifyArgs())

    const expiry = rig.clock.now + ACTION_VALIDITY_MS
    expect(result).toMatchObject({
      outcome: "unknown",
      note: unknownNote(isoTimeMs(expiry), isoTimeMs(expiry + CLOCK_SLACK_MS)),
      expires_at: isoTimeMs(expiry),
    })
    expect(result.orders).toMatchObject([{ ...unknown, leg: "order", cloid: cloidOf(OWNER, rig.clock.now, 0) }])
    expect(await rig.rows()).toMatchObject([{ kind: "modify", outcome: "unknown", id: result.ledger_row }])
    expect(rig.posts()).toHaveLength(1)
  })
})

describe("what an unanswered modify holds back", () => {
  async function dropped(): Promise<ModifyRig> {
    const rig = makeModifyRig()
    rig.fake.testnet.exchange.inject("dropped", { once: true })
    await rig.run(modifyArgs())
    return rig
  }

  test("a second modify is stale before the earlier one's expiry and half a minute more: nothing is posted, and the hash and the time are named", async () => {
    const rig = await dropped()
    const [row] = await rig.rows()
    const retryAt = isoTimeMs(Number(row?.nonce) + ACTION_VALIDITY_MS + CLOCK_SLACK_MS)
    for (const elapsed of [0, 60_000, ACTION_VALIDITY_MS + CLOCK_SLACK_MS]) {
      rig.clock.now = Number(row?.nonce) + elapsed
      const error = await rig.run(modifyArgs({ oid: 1002, price: "201" })).catch((caught: unknown) => caught)
      expect(error).toMatchObject({
        code: "stale",
        details: { ledger_row: row?.id, hash: row?.hash, try_again_after: retryAt },
      })
    }
    expect(rig.posts()).toHaveLength(1)
  })

  test("an order and a reduce are held back by it, and a cancel is not", async () => {
    const rig = await dropped()
    const order = defineHyperliquidOrder(deps(rig))
    await expect(invoke(order, orderArgs({ price: "99" }), rig.ctx)).rejects.toMatchObject({ code: "stale" })
    const reduce = defineHyperliquidReduce(deps(rig))
    rig.fake.testnet.account(OWNER).addPosition("BTC", { size: "2" })
    await expect(invoke(reduce, reduceArgs(), rig.ctx)).rejects.toMatchObject({ code: "stale" })

    const cancel = defineHyperliquidCancel(deps(rig))
    const before = lookups(rig).length
    const result = await invoke(cancel, { network: "testnet", account: "main", coin: "BTC", oids: [1002] }, rig.ctx)
    expect(result.outcome).toBe("confirmed")
    expect(lookups(rig)).toHaveLength(before)
    expect(rig.posts()).toHaveLength(2)
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["modify", "unknown"],
      ["cancel", "confirmed"],
    ])
  })

  test("after the expiry and the slack the old row is rejected and the new modify posts, with a nonce above the old one's", async () => {
    const rig = await dropped()
    const [row] = await rig.rows()
    rig.clock.now = Number(row?.nonce) + ACTION_VALIDITY_MS + CLOCK_SLACK_MS + 1
    expect((await rig.run(modifyArgs())).outcome).toBe("confirmed")

    const rows = await rig.rows()
    expect(rows.map((entry) => entry.outcome)).toEqual(["rejected", "confirmed"])
    expect(Number(rows[1]?.nonce)).toBeGreaterThan(Number(row?.nonce))
  })

  test("a modify row is looked up by the new client order id like an order's, and a cancel's is not looked up", async () => {
    const rig = makeModifyRig()
    const now = rig.clock.now
    const earlier = (kind: string, n: number, nonce: number): NewLedgerRow => ({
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
    })
    await withLedger(
      rig.stateDir,
      () => now,
      async (ledger) => {
        await ledger.add(earlier("modify", 1, now - 300_000))
        await ledger.add(earlier("cancel", 2, now - 200_000))
      },
    )
    expect((await rig.run(modifyArgs())).outcome).toBe("confirmed")
    const asked = lookups(rig).map((request) => (request.body as { oid: string | number }).oid)
    expect(asked).toContain(cloidOf(OWNER, now - 300_000, 0))
    expect(asked).not.toContain(cloidOf(OWNER, now - 200_000, 0))
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["modify", "rejected"],
      ["cancel", "unknown"],
      ["modify", "confirmed"],
    ])
  })
})
