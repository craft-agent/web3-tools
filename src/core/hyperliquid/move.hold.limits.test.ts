import { afterEach, describe, expect, test } from "bun:test"
import { withLedger } from "../ledger/store"
import { hashOf } from "../ledger/testing"
import type { NewLedgerRow } from "../ledger/rows"
import { invoke } from "../tool"
import { defineHyperliquidOrder } from "./order"
import { orderArgs } from "./order.testing"
import { cleanMoveRigs, makeMoveRig, sendArgs, transferArgs, withdrawArgs, type MoveRig } from "./move.testing"
import { LATER_NONCES_LIMIT, NONCE_WINDOW_MS } from "./write.moves"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

const SECOND_MS = 1000

/** A row of an earlier call: a send of `main` on testnet unless `changes` say otherwise. */
function earlier(n: number, nonce: number, changes: Partial<NewLedgerRow> = {}): NewLedgerRow {
  return {
    family: "hyperliquid",
    chain: "testnet",
    sender: OWNER,
    recipient: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    kind: "send",
    token: "USDC",
    amount: "400000000",
    hash: hashOf(n),
    nonce: String(nonce),
    last_valid_height: null,
    ...changes,
  }
}

/** Adds `rows` to the ledger, each settled as its second item says when it has one. */
async function seed(rig: MoveRig, ...rows: [NewLedgerRow, ("confirmed" | "rejected")?][]): Promise<void> {
  await withLedger(
    rig.stateDir,
    () => rig.clock.now,
    async (ledger) => {
      for (const [row, outcome] of rows) {
        const added = await ledger.add(row)
        if (outcome !== undefined) await ledger.settle(added.id, { outcome })
      }
    },
  )
}

const asked = (rig: MoveRig, type: string) => rig.fake.requests.filter((request) => request.type === type)

describe("an unanswered move that can no longer be taken", () => {
  test("past the venue's two days for a nonce it is rejected without a lookup, and the next move has a fresh nonce", async () => {
    const rig = makeMoveRig()
    const old = rig.clock.now - NONCE_WINDOW_MS - 1
    await seed(rig, [earlier(1, old)])

    const result = await rig.invoke(transferArgs({ to: "perp", amount: "2" }))

    const rows = await rig.rows()
    expect(rows.map((row) => row.outcome)).toEqual(["rejected", "confirmed"])
    expect(rows[0]?.note).toContain("past the venue's window")
    expect(rows[1]?.nonce).toBe(String(rig.clock.now))
    expect(result.outcome).toBe("confirmed")
    expect(asked(rig, "userNonFundingLedgerUpdates")).toEqual([])
  })

  test("a millisecond inside the two days it is looked up, and the next move takes its nonce", async () => {
    const rig = makeMoveRig()
    await seed(rig, [earlier(1, rig.clock.now - NONCE_WINDOW_MS + 1)])
    await rig.invoke(transferArgs({ to: "perp", amount: "2" }))
    expect(asked(rig, "userNonFundingLedgerUpdates")).toHaveLength(1)
    expect((await rig.rows())[0]?.outcome).toBe("rejected")
  })

  test("with a hundred later nonces of the sender taken it is rejected without a lookup, whatever kind of action they were", async () => {
    const rig = makeMoveRig()
    const nonce = rig.clock.now - 10_000
    const later = Array.from({ length: LATER_NONCES_LIMIT }, (_, index): [NewLedgerRow, "confirmed"] => [
      earlier(10 + index, nonce + 1 + index, { kind: index % 2 === 0 ? "order" : "cancel", token: null, amount: "1" }),
      "confirmed",
    ])
    await seed(rig, [earlier(1, nonce)], ...later)

    await rig.invoke(transferArgs({ to: "perp", amount: "2" }))

    const rows = await rig.rows()
    expect(rows[0]?.outcome).toBe("rejected")
    expect(rows[0]?.note).toContain("a hundred later nonces")
    expect(rows.at(-1)?.outcome).toBe("confirmed")
    expect(asked(rig, "userNonFundingLedgerUpdates")).toEqual([])
  })

  test("ninety-nine later nonces, rows that were rejected and rows of another sender or network do not count: the row is looked up", async () => {
    const rig = makeMoveRig()
    const nonce = rig.clock.now - 10_000
    const later = Array.from({ length: LATER_NONCES_LIMIT - 1 }, (_, index): [NewLedgerRow, "confirmed"] => [
      earlier(10 + index, nonce + 1 + index, { kind: "order", token: null, amount: "1" }),
      "confirmed",
    ])
    await seed(
      rig,
      [earlier(1, nonce)],
      ...later,
      [earlier(200, nonce + 500, { kind: "order" }), "rejected"],
      [earlier(201, nonce + 501, { sender: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" }), "confirmed"],
      [earlier(202, nonce + 502, { chain: "mainnet" }), "confirmed"],
      [earlier(203, nonce - 5), "confirmed"],
    )

    await rig.invoke(transferArgs({ to: "perp", amount: "2" }))

    expect(asked(rig, "userNonFundingLedgerUpdates")).toHaveLength(1)
    expect((await rig.rows())[0]?.outcome).toBe("rejected")
  })
})

describe("a move and an order hold nothing of each other", () => {
  const orderTool = (rig: MoveRig) =>
    defineHyperliquidOrder({ fetch: rig.fake.fetch, env: {}, now: () => rig.clock.now })

  test("an order runs while a move is unanswered, looks nothing up and leaves the move's row as it is", async () => {
    const rig = makeMoveRig()
    rig.fake.injectExchange("testnet", "lost", { once: true })
    await rig.invoke(withdrawArgs())
    rig.clock.now += SECOND_MS
    rig.fake.now += SECOND_MS

    const result = await invoke(orderTool(rig), orderArgs({ price: "99" }), rig.ctx)

    expect(result.outcome).toBe("confirmed")
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["withdraw", "unknown"],
      ["order", "confirmed"],
    ])
    expect(asked(rig, "userNonFundingLedgerUpdates")).toEqual([])
    expect(asked(rig, "orderStatus")).toEqual([])
  })

  test("a move runs while an order is unanswered, looks no order up and leaves the order's row as it is", async () => {
    const rig = makeMoveRig()
    rig.fake.injectExchange("testnet", "dropped", { once: true })
    await invoke(orderTool(rig), orderArgs({ price: "99" }), rig.ctx)
    rig.clock.now += SECOND_MS
    rig.fake.now += SECOND_MS
    const lookedUp = asked(rig, "orderStatus").length

    const result = await rig.invoke(sendArgs({ amount: "2" }))

    expect(result.outcome).toBe("confirmed")
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([
      ["order", "unknown"],
      ["send", "confirmed"],
    ])
    expect(asked(rig, "orderStatus")).toHaveLength(lookedUp)
    expect(asked(rig, "userNonFundingLedgerUpdates")).toEqual([])
  })

  test("the move's nonce is a fresh one beside an order that took a later one", async () => {
    const rig = makeMoveRig()
    await invoke(orderTool(rig), orderArgs({ price: "99" }), rig.ctx)
    await rig.invoke(sendArgs({ amount: "2" }))
    const [order, move] = await rig.rows()
    expect(Number(move?.nonce)).toBeGreaterThan(Number(order?.nonce))
  })
})

describe("an unanswered move that cannot be told about", () => {
  test("a failed read of the account's ledger is thrown, nothing is posted and the row stays open", async () => {
    const rig = makeMoveRig()
    rig.fake.injectExchange("testnet", "dropped", { once: true })
    await rig.invoke(withdrawArgs())
    const posts = rig.posts().length
    rig.fake.inject("testnet", "userNonFundingLedgerUpdates", { status: 500, body: null }, { once: true })

    await expect(rig.invoke(sendArgs({ amount: "2" }))).rejects.toMatchObject({ code: "upstream_error" })

    expect(rig.posts()).toHaveLength(posts)
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["unknown"])
  })

  test("an answer of another shape is an unexpected answer, not a move that was not found", async () => {
    const rig = makeMoveRig()
    rig.fake.injectExchange("testnet", "dropped", { once: true })
    await rig.invoke(withdrawArgs())
    rig.fake.inject("testnet", "userNonFundingLedgerUpdates", { json: { rows: [] } }, { once: true })
    await expect(rig.invoke(sendArgs({ amount: "2" }))).rejects.toThrow("unexpected list of ledger updates")
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["unknown"])
  })

  test("a row that was settled is not looked up again", async () => {
    const rig = makeMoveRig()
    await rig.invoke(sendArgs({ amount: "2" }))
    await rig.invoke(sendArgs({ amount: "3" }))
    expect(asked(rig, "userNonFundingLedgerUpdates")).toEqual([])
  })
})
