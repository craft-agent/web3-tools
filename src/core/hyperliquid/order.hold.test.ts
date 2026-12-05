import { afterEach, describe, expect, test } from "bun:test"
import { withLedger } from "../ledger/store"
import { hashOf } from "../ledger/testing"
import type { NewLedgerRow } from "../ledger/rows"
import { cloidOf } from "./order.cloid"
import { cleanOrderRigs, makeOrderRig, orderArgs, type OrderRig } from "./order.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanOrderRigs)

const OTHER_SENDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
const MINUTE_MS = 60_000

/** A row of an earlier call: an order of `main` on testnet unless `changes` say otherwise. */
function earlier(n: number, nonce: number, changes: Partial<NewLedgerRow> = {}): NewLedgerRow {
  return {
    family: "hyperliquid",
    chain: "testnet",
    sender: OWNER,
    recipient: "BTC",
    kind: "order",
    token: null,
    amount: "10000",
    hash: hashOf(n),
    nonce: String(nonce),
    last_valid_height: null,
    ...changes,
  }
}

async function seed(rig: OrderRig, ...rows: NewLedgerRow[]): Promise<void> {
  await withLedger(
    rig.stateDir,
    () => rig.clock.now,
    async (ledger) => {
      for (const row of rows) await ledger.add(row)
    },
  )
}

const asked = (rig: OrderRig) => rig.fake.requests.filter((request) => request.type === "orderStatus")

describe("the open rows an order settles before it posts", () => {
  test("each open order row of the sender on the network, oldest first: found is confirmed, gone and expired is rejected", async () => {
    const rig = makeOrderRig()
    const now = rig.clock.now
    const [found, gone, cancel] = [now - 5 * MINUTE_MS, now - 4 * MINUTE_MS, now - 3 * MINUTE_MS]
    rig.fake.testnet.account(OWNER).addOpenOrder({
      coin: "BTC",
      side: "B",
      price: "100",
      size: "1",
      cloid: cloidOf(OWNER, found, 0),
    })
    await seed(
      rig,
      earlier(1, found),
      earlier(2, gone),
      earlier(3, cancel, { kind: "cancel", amount: "0" }),
      earlier(4, now - 2 * MINUTE_MS, { sender: OTHER_SENDER }),
      earlier(5, now - 2 * MINUTE_MS, { chain: "mainnet" }),
    )

    const result = await rig.run(orderArgs({ price: "99" }))

    expect(result.outcome).toBe("confirmed")
    expect(asked(rig).map((request) => (request.body as { oid: string }).oid)).toEqual([
      cloidOf(OWNER, found, 0),
      cloidOf(OWNER, gone, 0),
    ])
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["order", "confirmed"],
      ["order", "rejected"],
      ["cancel", "unknown"],
      ["order", "unknown"],
      ["order", "unknown"],
      ["order", "confirmed"],
    ])
    expect(rig.posts()).toHaveLength(1)
  })

  test("the first row that cannot be told holds the write, and the ones before it stay settled", async () => {
    const rig = makeOrderRig()
    const now = rig.clock.now
    await seed(rig, earlier(1, now - 5 * MINUTE_MS), earlier(2, now - 20_000))

    await expect(rig.run(orderArgs({ price: "99" }))).rejects.toMatchObject({ code: "stale" })

    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["rejected", "unknown"])
    expect(rig.posts()).toEqual([])
  })

  test("a cancel that got no answer holds no order back, and an order asks nothing of the venue before it posts", async () => {
    const rig = makeOrderRig()
    await seed(rig, earlier(1, rig.clock.now - 10_000, { kind: "cancel", amount: "0" }))
    expect((await rig.run(orderArgs({ price: "99" }))).outcome).toBe("confirmed")
    expect(asked(rig)).toEqual([])
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["unknown", "confirmed"])
  })

  test("an order row that was settled is not looked up again", async () => {
    const rig = makeOrderRig()
    await rig.run(orderArgs())
    await rig.run(orderArgs({ price: "99" }))
    expect(asked(rig)).toEqual([])
  })
})
