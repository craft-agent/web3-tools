import { afterEach, describe, expect, test } from "bun:test"
import { holdsKeyMaterial } from "../signer/testing"
import { addMarkets, SPOT_INDEX } from "./cancel.fixtures"
import {
  CLOID_1,
  CLOID_2,
  OID_1,
  OID_2,
  cancelArgs,
  cleanCancelRigs,
  makeCancelRig,
  type CancelRig,
} from "./cancel.testing"
import { NO_SUCH_ORDER } from "./testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanCancelRigs)

const openOrders = (rig: CancelRig, network: "mainnet" | "testnet" = "testnet") =>
  (rig.fake[network].account(OWNER).openOrdersAnswer(null) as { oid: number }[]).map((order) => order.oid)

const canceled = (oid: number | null, cloid: string | null = null) => ({
  oid,
  cloid,
  status: "canceled" as const,
  error: null,
})

type PostedCancels = { action: { cancels: { a: number; o: number }[] } }

describe("canceling orders that are open", () => {
  test("by id: both orders are gone, the row is confirmed, and the result lists each as canceled", async () => {
    const rig = makeCancelRig()
    const result = await rig.run(cancelArgs())

    const [row] = await rig.rows()
    expect(result).toEqual({
      network: "testnet",
      account: OWNER,
      coin: "BTC",
      hash: row!.hash,
      ledger_row: row!.id,
      outcome: "confirmed",
      orders: [canceled(OID_1), canceled(OID_2)],
      note: null,
    })
    expect(openOrders(rig)).toEqual([])
    expect(row).toMatchObject({
      family: "hyperliquid",
      chain: "testnet",
      sender: OWNER,
      kind: "cancel",
      recipient: "BTC",
      token: null,
      amount: "0",
      nonce: String(rig.clock.now),
      last_valid_height: null,
      outcome: "confirmed",
    })
    expect(rig.posts()).toHaveLength(1)
  })

  test("by client id: the same, and each entry names the client id", async () => {
    const rig = makeCancelRig()
    const result = await rig.run(cancelArgs({ oids: undefined, cloids: [CLOID_2, CLOID_1] }))
    expect(result.outcome).toBe("confirmed")
    expect(result.orders).toEqual([canceled(null, CLOID_2), canceled(null, CLOID_1)])
    expect(openOrders(rig)).toEqual([])
    expect(rig.posts()[0]?.type).toBe("cancelByCloid")
  })

  test("one open and one already gone: confirmed, with the venue's sentence for the one it could not cancel", async () => {
    const rig = makeCancelRig()
    const result = await rig.run(cancelArgs({ oids: [OID_1, 4040] }))
    expect(result.outcome).toBe("confirmed")
    expect(result.note).toBeNull()
    expect(result.orders).toEqual([canceled(OID_1), { oid: 4040, cloid: null, status: "error", error: NO_SUCH_ORDER }])
    expect(openOrders(rig)).toEqual([OID_2])
    expect((await rig.rows())[0]?.outcome).toBe("confirmed")
  })

  test("none open: rejected is returned, not thrown, with the note, and the row is rejected", async () => {
    const rig = makeCancelRig()
    const result = await rig.run(cancelArgs({ oids: [4040, 4041] }))
    expect(result.outcome).toBe("rejected")
    expect(result.orders.map((order) => [order.status, order.error])).toEqual([
      ["error", NO_SUCH_ORDER],
      ["error", NO_SUCH_ORDER],
    ])
    expect(result.note).toBe("None of the orders was canceled: each came back as an error.")
    expect((await rig.rows())[0]).toMatchObject({ outcome: "rejected", id: result.ledger_row })
    expect(openOrders(rig)).toEqual([OID_1, OID_2])
  })

  test("canceling again an order that is gone is the same call again, harmless, and takes a new nonce", async () => {
    const rig = makeCancelRig()
    await rig.run(cancelArgs())
    const again = await rig.run(cancelArgs())
    expect(again.outcome).toBe("rejected")
    const nonces = (await rig.rows()).map((row) => Number(row.nonce))
    expect(nonces[1]).toBe(nonces[0]! + 1)
    expect(rig.posts()).toHaveLength(2)
  })

  test("asks no one: an idempotent write is covered by the harness's own approval", async () => {
    const rig = makeCancelRig()
    const asked: string[] = []
    rig.ctx = {
      ...rig.ctx,
      confirm: async ({ message }) => {
        asked.push(message)
        return true
      },
    }
    expect((await rig.run(cancelArgs())).outcome).toBe("confirmed")
    expect(asked).toEqual([])
  })
})

describe("canceling on other markets and networks", () => {
  test("a perp of a builder dex is signed with its own asset id, 110000 for the dex's first market", async () => {
    const rig = makeCancelRig()
    addMarkets(rig)
    const result = await rig.run(cancelArgs({ coin: "GOLD", dex: "xyz", oids: [3001] }))
    expect(result).toMatchObject({ coin: "xyz:GOLD", outcome: "confirmed", orders: [canceled(3001)] })
    const body = rig.posts()[0]!.body as PostedCancels
    expect(body.action.cancels).toEqual([{ a: 110000, o: 3001 }])
    expect((await rig.rows())[0]).toMatchObject({ recipient: "xyz:GOLD" })
  })

  test("a spot pair is signed with 10000 and its index", async () => {
    const rig = makeCancelRig()
    addMarkets(rig)
    const result = await rig.run(cancelArgs({ coin: "PURR/USDC", oids: [3002] }))
    expect(result).toMatchObject({ coin: `@${SPOT_INDEX}`, outcome: "confirmed", orders: [canceled(3002)] })
    const body = rig.posts()[0]!.body as PostedCancels
    expect(body.action.cancels).toEqual([{ a: 10000 + SPOT_INDEX, o: 3002 }])
  })

  test("an order on another market than the one named is not canceled by it", async () => {
    const rig = makeCancelRig()
    addMarkets(rig)
    const result = await rig.run(cancelArgs({ coin: "ETH", oids: [OID_1] }))
    expect(result.outcome).toBe("rejected")
    expect(openOrders(rig)).toContain(OID_1)
  })

  test("a testnet cancel sends nothing to mainnet's host and leaves mainnet's orders alone", async () => {
    const rig = makeCancelRig()
    await rig.run(cancelArgs({ network: "testnet" }))
    expect(new Set(rig.fake.requests.map((request) => request.network))).toEqual(new Set(["testnet"]))
    expect(openOrders(rig, "mainnet")).toEqual([OID_1, OID_2])
    expect(rig.fake.mainnet.exchange.nonces(OWNER)).toEqual([])
    const mainnet = await rig.run(cancelArgs({ network: "mainnet" }))
    expect(mainnet).toMatchObject({ network: "mainnet", outcome: "confirmed" })
    expect(rig.posts().map((request) => request.network)).toEqual(["testnet", "mainnet"])
    expect((await rig.rows()).map((row) => row.chain)).toEqual(["testnet", "mainnet"])
  })

  test("another wallet cancels as its own address, which the venue does not know here", async () => {
    const rig = makeCancelRig()
    const result = await rig.run(cancelArgs({ account: "savings" })).catch((caught: unknown) => caught)
    expect(result).toMatchObject({ code: "upstream_error", message: expect.stringContaining("refused the action") })
    expect(openOrders(rig)).toEqual([OID_1, OID_2])
  })
})

describe("what a cancel leaves behind", () => {
  test("no result or ledger row holds a key, and none holds the signature that was posted", async () => {
    const rig = makeCancelRig()
    const result = await rig.run(cancelArgs())
    const { signature } = rig.posts()[0]!.body as { signature: { r: string; s: string } }
    const shown = JSON.stringify([result, await rig.rows()])
    expect(holdsKeyMaterial(result)).toBe(false)
    for (const secret of [signature.r, signature.s]) expect(shown).not.toContain(secret)
  })
})
