import { afterEach, describe, expect, test } from "bun:test"
import { holdsKeyMaterial } from "../signer/testing"
import { isoTimeMs } from "../time"
import { cloidOf } from "./order.cloid"
import { NOT_PLACED, NO_MATCH, WOULD_CROSS } from "./testing"
import { cleanReduceRigs, makeReduceRig, reduceArgs, tpslArgs, type ReduceRig } from "./reduce.testing"
import { ACTION_VALIDITY_MS } from "./write.driver"
import { OWNER } from "./write.fixtures"

afterEach(cleanReduceRigs)

const NOTHING = { filled_size: null, average_price: null, error: null }

/** The positions `main` holds on testnet's own dex, as `[coin, signed size]`. */
function positions(rig: ReduceRig): [string, string][] {
  const { assetPositions } = rig.fake.testnet.account(OWNER).perpAnswer(null, rig.clock.now) as {
    assetPositions: { position: { coin: string; szi: string } }[]
  }
  return assetPositions.map(({ position }) => [position.coin, position.szi])
}

const openOrders = (rig: ReduceRig) =>
  rig.fake.testnet.account(OWNER).openOrdersAnswer(null) as {
    oid: number
    reduceOnly: boolean
    isTrigger: boolean
    isPositionTpsl: boolean
    tif: string | null
    limitPx: string
    cloid: string | null
  }[]

describe("closing", () => {
  test("a close of a long fills at the mid: the position shrinks, the result names the order and the row is a confirmed reduce", async () => {
    const rig = makeReduceRig()
    const result = await rig.run(reduceArgs())

    const [row] = await rig.rows()
    expect(result).toEqual({
      network: "testnet",
      account: OWNER,
      coin: "BTC",
      side: "sell",
      hash: row!.hash,
      ledger_row: row!.id,
      outcome: "confirmed",
      orders: [
        {
          leg: "order",
          cloid: cloidOf(OWNER, rig.clock.now, 0),
          oid: expect.any(Number),
          status: "filled",
          filled_size: "1",
          average_price: "100.25",
          error: null,
        },
      ],
      expires_at: isoTimeMs(rig.clock.now + ACTION_VALIDITY_MS),
      note: null,
    })
    expect(row).toMatchObject({ kind: "reduce", recipient: "BTC", amount: "10000", outcome: "confirmed" })
    expect(positions(rig)).toEqual([
      ["BTC", "1"],
      ["ETH", "-3"],
    ])
    expect(rig.posts()).toHaveLength(1)
  })

  test("a close of the whole position leaves none, and a close of a short buys it back", async () => {
    const rig = makeReduceRig()
    await rig.run(reduceArgs({ size: "2" }))
    await rig.run(reduceArgs({ coin: "ETH", side: "buy", size: "1", price: "101" }))
    expect(positions(rig)).toEqual([["ETH", "-2"]])
  })

  test("the position is read from the venue every time: a second close is held to what is left", async () => {
    const rig = makeReduceRig()
    await rig.run(reduceArgs({ size: "1.5" }))
    await expect(rig.run(reduceArgs({ size: "1" }))).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("more than the position's size, 0.5"),
    })
    expect(rig.posts()).toHaveLength(1)
  })
})

describe("a limit reduce", () => {
  test("rests as a reduce-only order, and changes no position", async () => {
    const rig = makeReduceRig()
    const result = await rig.run(reduceArgs({ kind: "limit", price: "150", size: "0.5" }))

    expect(result.orders).toMatchObject([{ leg: "order", status: "resting", oid: expect.any(Number), ...NOTHING }])
    expect(openOrders(rig)).toMatchObject([
      { oid: result.orders[0]?.oid, reduceOnly: true, isTrigger: false, tif: "Gtc", limitPx: "150" },
    ])
    expect(positions(rig)[0]).toEqual(["BTC", "2"])
  })

  test("one the venue would refuse is its order's own error, returned as rejected: a post-only one that crosses, an immediate one that does not", async () => {
    const rig = makeReduceRig()
    const crossing = await rig.run(reduceArgs({ kind: "limit", price: "99", tif: "alo" }))
    expect(crossing).toMatchObject({ outcome: "rejected", orders: [{ status: "error", error: WOULD_CROSS }] })
    expect(crossing.note).toBe("None of the orders took effect: each came back as an error.")
    const idle = await rig.run(reduceArgs({ kind: "limit", price: "150", tif: "ioc" }))
    expect(idle).toMatchObject({ outcome: "rejected", orders: [{ status: "error", error: NO_MATCH }] })
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["rejected", "rejected"])
    expect(positions(rig)[0]).toEqual(["BTC", "2"])
  })

  test("an order worth under 10 is not refused by the tool, and the venue does not refuse a reduce-only one", async () => {
    const rig = makeReduceRig()
    const result = await rig.run(reduceArgs({ kind: "limit", price: "150", size: "0.05" }))
    expect(result.orders[0]?.status).toBe("resting")
  })
})

describe("a take-profit and stop-loss", () => {
  test("wait for their triggers, and each order has the client id of its place", async () => {
    const rig = makeReduceRig()
    const result = await rig.run(tpslArgs())

    const nonce = rig.clock.now
    expect(result.outcome).toBe("confirmed")
    expect(result.orders).toEqual([
      { leg: "tp", cloid: cloidOf(OWNER, nonce, 0), oid: null, status: "waiting_for_trigger", ...NOTHING },
      { leg: "sl", cloid: cloidOf(OWNER, nonce, 1), oid: null, status: "waiting_for_trigger", ...NOTHING },
    ])
    expect(
      openOrders(rig).map((order) => [order.cloid, order.reduceOnly, order.isTrigger, order.isPositionTpsl]),
    ).toEqual([
      [cloidOf(OWNER, nonce, 0), true, true, true],
      [cloidOf(OWNER, nonce, 1), true, true, true],
    ])
    expect(positions(rig)[0]).toEqual(["BTC", "2"])
  })

  test("a stop-loss alone is the only order, and its leg is named as the leg it is", async () => {
    const rig = makeReduceRig()
    const result = await rig.run(tpslArgs({ tp: undefined }))
    expect(result.orders.map((order) => [order.leg, order.status])).toEqual([["sl", "waiting_for_trigger"]])
    expect(result.orders[0]?.cloid).toBe(cloidOf(OWNER, rig.clock.now, 0))
  })

  test("a leg the venue refuses on its own is an error for that leg, and the one that took effect keeps the call confirmed", async () => {
    const rig = makeReduceRig()
    const json = {
      status: "ok",
      response: { type: "order", data: { statuses: [{ error: "Leg refused." }, "waitingForTrigger"] } },
    }
    rig.fake.testnet.exchange.inject({ json })
    const result = await rig.run(tpslArgs())
    expect(result).toMatchObject({ outcome: "confirmed", note: null })
    expect(result.orders.map((order) => [order.leg, order.status, order.error])).toEqual([
      ["tp", "error", "Leg refused."],
      ["sl", "waiting_for_trigger", null],
    ])
  })

  test("legs the venue refuses together are rejected, with the venue's sentences", async () => {
    const rig = makeReduceRig()
    const json = {
      status: "ok",
      response: { type: "order", data: { statuses: [{ error: "No." }, { error: NOT_PLACED }] } },
    }
    rig.fake.testnet.exchange.inject({ json })
    const result = await rig.run(tpslArgs())
    expect(result.outcome).toBe("rejected")
    expect(result.orders.map((order) => order.error)).toEqual(["No.", NOT_PLACED])
    expect((await rig.rows())[0]?.outcome).toBe("rejected")
  })
})

describe("what the venue refuses as a whole, and what a reduce leaves behind", () => {
  test("an err fails the call with the venue's sentence, and the row is rejected", async () => {
    const rig = makeReduceRig()
    rig.fake.testnet.exchange.inject({ json: { status: "err", response: "Too many cumulative requests sent" } })
    await expect(rig.run(reduceArgs())).rejects.toMatchObject({
      code: "upstream_error",
      message: "Hyperliquid testnet refused the action: Too many cumulative requests sent. Nothing changed.",
    })
    expect(await rig.rows()).toMatchObject([{ kind: "reduce", outcome: "rejected" }])
  })

  test("it never asks the person itself: an add write rests on the harness's approval", async () => {
    const rig = makeReduceRig()
    const asked: string[] = []
    rig.ctx = {
      ...rig.ctx,
      confirm: async ({ message }) => {
        asked.push(message)
        return false
      },
    }
    expect((await rig.run(reduceArgs())).outcome).toBe("confirmed")
    expect(asked).toEqual([])
  })

  test("no result or ledger row holds a key, and none holds the signature that was posted", async () => {
    const rig = makeReduceRig()
    const result = await rig.run(reduceArgs())
    const { signature } = rig.posts()[0]!.body as { signature: { r: string; s: string } }
    const shown = JSON.stringify([result, await rig.rows()])
    expect(holdsKeyMaterial(result)).toBe(false)
    for (const secret of [signature.r, signature.s]) expect(shown).not.toContain(secret)
  })

  test("a testnet reduce sends nothing to mainnet's host, and mainnet keeps its own ledger chain", async () => {
    const rig = makeReduceRig()
    await rig.run(reduceArgs())
    expect(new Set(rig.fake.requests.map((request) => request.network))).toEqual(new Set(["testnet"]))
    expect((await rig.run(reduceArgs({ network: "mainnet" }))).outcome).toBe("confirmed")
    expect((await rig.rows()).map((row) => row.chain)).toEqual(["testnet", "mainnet"])
  })
})
