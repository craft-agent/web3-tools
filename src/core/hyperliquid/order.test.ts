import { afterEach, describe, expect, test } from "bun:test"
import { holdsKeyMaterial } from "../signer/testing"
import { isoTimeMs } from "../time"
import { cloidOf } from "./order.cloid"
import { cleanOrderRigs, makeOrderRig, openOids, orderArgs, postedAction } from "./order.testing"
import { ACTION_VALIDITY_MS } from "./write.driver"
import { OWNER } from "./write.fixtures"

afterEach(cleanOrderRigs)

describe("placing an order", () => {
  test("a limit buy below the mid rests: the row is confirmed and the result names the order, its id and its client id", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs())

    const [row] = await rig.rows()
    const cloid = cloidOf(OWNER, rig.clock.now, 0)
    expect(result).toEqual({
      network: "testnet",
      account: OWNER,
      coin: "BTC",
      side: "buy",
      hash: row!.hash,
      ledger_row: row!.id,
      outcome: "confirmed",
      orders: [
        {
          leg: "order",
          cloid,
          oid: openOids(rig)[0],
          status: "resting",
          filled_size: null,
          average_price: null,
          error: null,
        },
      ],
      expires_at: isoTimeMs(rig.clock.now + ACTION_VALIDITY_MS),
      note: null,
    })
    expect(row).toMatchObject({
      family: "hyperliquid",
      chain: "testnet",
      sender: OWNER,
      kind: "order",
      recipient: "BTC",
      token: null,
      amount: "10000",
      nonce: String(rig.clock.now),
      outcome: "confirmed",
    })
    expect(rig.posts()).toHaveLength(1)
    expect(openOids(rig)).toHaveLength(1)
  })

  test("the posted order carries the derived client id, and a limit order is signed as the wire has it", async () => {
    const rig = makeOrderRig()
    await rig.run(orderArgs({ tif: "alo" }))
    expect(postedAction(rig)).toEqual({
      type: "order",
      orders: [
        {
          a: 0,
          b: true,
          p: "100",
          s: "1",
          r: false,
          t: { limit: { tif: "Alo" } },
          c: cloidOf(OWNER, rig.clock.now, 0),
        },
      ],
      grouping: "na",
    })
  })

  test("a limit order that crosses the mid fills whole at the mid, and the position changes by the size", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ price: "101" }))
    expect(result.outcome).toBe("confirmed")
    expect(result.orders).toMatchObject([{ status: "filled", filled_size: "1", average_price: "100.25", error: null }])
    expect(result.orders[0]?.oid).toEqual(expect.any(Number))
    const { assetPositions } = rig.fake.testnet.account(OWNER).perpAnswer(null, rig.clock.now) as {
      assetPositions: { position: { coin: string; szi: string } }[]
    }
    expect(assetPositions.map(({ position }) => [position.coin, position.szi])).toEqual([["BTC", "1"]])
    expect(openOids(rig)).toEqual([])
  })

  test("an immediate-or-cancel limit that does not cross is the venue's error for that order, returned as rejected", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ tif: "ioc" }))
    expect(result.outcome).toBe("rejected")
    expect(result.orders).toMatchObject([
      { status: "error", oid: null, error: "Order could not immediately match against any resting orders." },
    ])
    expect(result.note).toBe("None of the orders took effect: each came back as an error.")
    expect((await rig.rows())[0]).toMatchObject({ outcome: "rejected", id: result.ledger_row })
  })

  test("a post-only order that would cross is the venue's error for that order", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ tif: "alo", price: "101" }))
    expect(result).toMatchObject({ outcome: "rejected", orders: [{ status: "error" }] })
  })

  test("a market buy is an immediate-or-cancel limit at the worst price given, and fills at the mid", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ type: "market", price: "101" }))
    expect(postedAction(rig).orders[0]).toMatchObject({ p: "101", t: { limit: { tif: "Ioc" } }, r: false, b: true })
    expect(result.orders).toMatchObject([{ status: "filled", filled_size: "1", average_price: "100.25" }])
  })

  test("a market sell fills too, and the position goes short", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs({ side: "sell", type: "market", price: "99" }))
    expect(result.orders).toMatchObject([{ status: "filled" }])
    expect(postedAction(rig).orders[0]).toMatchObject({ b: false, p: "99", t: { limit: { tif: "Ioc" } } })
    const { assetPositions } = rig.fake.testnet.account(OWNER).perpAnswer(null, rig.clock.now) as {
      assetPositions: { position: { szi: string } }[]
    }
    expect(assetPositions[0]?.position.szi).toBe("-1")
  })
})

describe("what an order leaves behind", () => {
  test("no result or ledger row holds a key, and none holds the signature that was posted", async () => {
    const rig = makeOrderRig()
    const result = await rig.run(orderArgs())
    const { signature } = rig.posts()[0]!.body as { signature: { r: string; s: string } }
    const shown = JSON.stringify([result, await rig.rows()])
    expect(holdsKeyMaterial(result)).toBe(false)
    for (const secret of [signature.r, signature.s]) expect(shown).not.toContain(secret)
  })

  test("a testnet order sends nothing to mainnet's host, and mainnet keeps its own ledger chain", async () => {
    const rig = makeOrderRig()
    await rig.run(orderArgs({ network: "testnet" }))
    expect(new Set(rig.fake.requests.map((request) => request.network))).toEqual(new Set(["testnet"]))
    expect(rig.fake.mainnet.exchange.nonces(OWNER)).toEqual([])
    const mainnet = await rig.run(orderArgs({ network: "mainnet" }))
    expect(mainnet).toMatchObject({ network: "mainnet", outcome: "confirmed" })
    expect((await rig.rows()).map((row) => row.chain)).toEqual(["testnet", "mainnet"])
    expect(rig.posts().map((request) => request.network)).toEqual(["testnet", "mainnet"])
  })

  test("asks the person where the harness has not: an administrative write is confirmed by the hook", async () => {
    const rig = makeOrderRig()
    const asked: string[] = []
    rig.ctx = {
      ...rig.ctx,
      confirm: async ({ message }) => {
        asked.push(message)
        return false
      },
    }
    await expect(rig.run(orderArgs())).rejects.toMatchObject({ code: "declined" })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain("Buy 1 BTC on Hyperliquid testnet")
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })
})
