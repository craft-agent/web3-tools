import { afterEach, describe, expect, test } from "bun:test"
import { UNKNOWN_NOTE } from "./cancel.result"
import { OID_1, OID_2, cancelArgs, cleanCancelRigs, makeCancelRig } from "./cancel.testing"
import type { FakeExchangeFault } from "./testing"

afterEach(cleanCancelRigs)

const GONE = { cloid: null, status: "unknown" as const, error: null }

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  )
}

describe("a cancel the venue refuses", () => {
  test("an err for the whole action fails the call with the venue's sentence and the row's id, and the row is rejected", async () => {
    const rig = makeCancelRig()
    rig.fake.testnet.exchange.inject({ json: { status: "err", response: "Cannot cancel now" } })
    const error = await failure(rig.run(cancelArgs()))

    const [row] = await rig.rows()
    expect(error).toMatchObject({
      code: "upstream_error",
      message: "Hyperliquid testnet refused the action: Cannot cancel now. Nothing changed.",
      details: { ledger_row: row!.id },
    })
    expect(row).toMatchObject({ outcome: "rejected" })
    expect(rig.posts()).toHaveLength(1)
  })

  test("a 429 is rate_limited, the row is rejected, and nothing is retried", async () => {
    const rig = makeCancelRig()
    rig.fake.testnet.exchange.inject({ status: 429, headers: { "retry-after": "4" } })
    const error = await failure(rig.run(cancelArgs()))

    expect(error).toMatchObject({ code: "rate_limited", details: { retry_after_s: 4 } })
    expect((error as Error).message).toContain("Hyperliquid testnet")
    expect(await rig.rows()).toMatchObject([{ outcome: "rejected" }])
    expect(rig.posts()).toHaveLength(1)
  })

  test("another 4xx is upstream_error naming the network, and the row is rejected", async () => {
    const rig = makeCancelRig()
    rig.fake.testnet.exchange.inject({ status: 422, body: "Failed to deserialize" })
    const error = await failure(rig.run(cancelArgs()))
    expect(error).toMatchObject({ code: "upstream_error", message: "Hyperliquid testnet answered HTTP 422." })
    expect(await rig.rows()).toMatchObject([{ outcome: "rejected" }])
  })
})

describe("a cancel with no answer to read", () => {
  const unanswered: [string, FakeExchangeFault][] = [
    ["a 500", { status: 500, body: null }],
    ["a 502 after the action was applied", { applied: { status: 502 } }],
    ["a body that is not JSON", { status: 200, body: "<html>hi</html>" }],
    ["an answer lost after the action was applied", "lost"],
    ["a connection that failed before", "dropped"],
  ]

  test.each(unanswered)(
    "%s is returned as unknown with the note, once, and the row stays unknown",
    async (_what, fault) => {
      const rig = makeCancelRig()
      rig.fake.testnet.exchange.inject(fault)
      const result = await rig.run(cancelArgs())

      expect(result).toMatchObject({ outcome: "unknown", note: UNKNOWN_NOTE })
      expect(result.orders).toEqual([
        { ...GONE, oid: OID_1 },
        { ...GONE, oid: OID_2 },
      ])
      expect(await rig.rows()).toMatchObject([{ outcome: "unknown", id: result.ledger_row, hash: result.hash }])
      expect(rig.posts()).toHaveLength(1)
    },
  )

  test("the note says the orders' state can be read and that canceling again is harmless", () => {
    expect(UNKNOWN_NOTE).toContain("web3_hyperliquid_read (method orders)")
    expect(UNKNOWN_NOTE).toContain("canceling again is harmless")
  })

  test("a call after one with no answer still posts, with a higher nonce", async () => {
    const rig = makeCancelRig()
    rig.fake.testnet.exchange.inject("lost", { once: true })
    const first = await rig.run(cancelArgs())
    const second = await rig.run(cancelArgs())

    expect(first.outcome).toBe("unknown")
    expect(second.outcome).toBe("rejected")
    const [one, two] = await rig.rows()
    expect(Number(two!.nonce)).toBe(Number(one!.nonce) + 1)
    expect(rig.posts()).toHaveLength(2)
  })

  test("an answer that is not a cancel's list of statuses of the ids' length is no answer, whatever the row says", async () => {
    const answers = [
      { status: "ok", response: { type: "cancel", data: { statuses: ["success"] } } },
      { status: "ok", response: { type: "cancel", data: { statuses: [] } } },
      { status: "ok", response: { type: "cancel", data: { statuses: ["success", "success", "success"] } } },
      { status: "ok", response: { type: "default" } },
    ]
    for (const json of answers) {
      const rig = makeCancelRig()
      rig.fake.testnet.exchange.inject({ json })
      const result = await rig.run(cancelArgs())

      expect(result).toMatchObject({ outcome: "unknown", note: UNKNOWN_NOTE })
      expect(result.orders.map((order) => order.status)).toEqual(["unknown", "unknown"])
      expect(rig.posts()).toHaveLength(1)
      expect(await rig.rows()).toMatchObject([{ outcome: "confirmed" }])
    }
  })
})

describe("a cancel whose market changed under the lock", () => {
  test("is stale: nothing is signed, recorded or posted", async () => {
    const rig = makeCancelRig()
    rig.beforeInfo = (type, count) => {
      // The gate, execute and the rebuild under the lock each read the listing; the third finds BTC moved.
      if (type === "metaAndAssetCtxs" && count === 3) rig.fake.testnet.setOwnMarkets(["ETH", "BTC"])
    }
    await expect(rig.invoke(cancelArgs())).rejects.toMatchObject({ code: "stale" })
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })
})
