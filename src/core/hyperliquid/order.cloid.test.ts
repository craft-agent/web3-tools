import { describe, expect, test } from "bun:test"
import { keccak_256 } from "@noble/hashes/sha3.js"
import type { L1Action } from "./action"
import { carriesCloids, cloidOf, withCloids, withoutCloids } from "./order.cloid"
import { OWNER } from "./write.fixtures"

const NONCE = 1_781_526_896_789

const ORDER: Extract<L1Action, { type: "order" }> = {
  type: "order",
  orders: [
    { asset: 0, isBuy: true, price: "100", size: "1", reduceOnly: false, type: { limit: "Gtc" } },
    {
      asset: 0,
      isBuy: false,
      price: "90",
      size: "1",
      reduceOnly: true,
      type: { trigger: { price: "100", kind: "tp" } },
    },
  ],
  grouping: "normalTpsl",
}

describe("cloidOf", () => {
  test("is 0x and the first 16 bytes of keccak256(phrase, sender, nonce as 8 bytes, index as 1 byte)", () => {
    const bytes = Buffer.concat([
      Buffer.from("hyperliquid client order id", "utf8"),
      Buffer.from(OWNER.slice(2), "hex"),
      Buffer.from("0000019ecb472095", "hex"),
      Buffer.from([2]),
    ])
    expect(cloidOf(OWNER, NONCE, 2)).toBe(`0x${Buffer.from(keccak_256(bytes)).subarray(0, 16).toString("hex")}`)
  })

  test("is the same for the same sender, nonce and index, in any case of the address", () => {
    expect(cloidOf(OWNER.toLowerCase(), NONCE, 0)).toBe(cloidOf(OWNER, NONCE, 0))
    expect(cloidOf(OWNER, BigInt(NONCE), 0)).toBe(cloidOf(OWNER, NONCE, 0))
    expect(cloidOf(OWNER, NONCE, 0)).toMatch(/^0x[0-9a-f]{32}$/)
  })

  test("differs by leg, by nonce and by sender", () => {
    const ids = [
      cloidOf(OWNER, NONCE, 0),
      cloidOf(OWNER, NONCE, 1),
      cloidOf(OWNER, NONCE, 2),
      cloidOf(OWNER, NONCE + 1, 0),
      cloidOf("0x70997970C51812dc3A010C7d01b50e0d17dc79C8", NONCE, 0),
    ]
    expect(new Set(ids).size).toBe(ids.length)
  })

  test("a nonce of 8 bytes is kept whole", () => {
    expect(cloidOf(OWNER, 2n ** 63n, 0)).not.toBe(cloidOf(OWNER, 0, 0))
  })
})

describe("withCloids and withoutCloids", () => {
  test("every order of the action gets the id of its place, and taking them away gives back the action", () => {
    const signed = withCloids(ORDER, OWNER, NONCE)
    expect(signed.orders.map((order) => order.cloid)).toEqual([cloidOf(OWNER, NONCE, 0), cloidOf(OWNER, NONCE, 1)])
    expect(ORDER.orders.every((order) => order.cloid === undefined)).toBe(true)
    expect(withoutCloids(signed)).toEqual(ORDER)
    expect(JSON.stringify(withoutCloids(signed))).toBe(JSON.stringify(ORDER))
  })

  test("a modify's new order gets the id of the first place, the id it replaces is kept, and taking it away gives back the action", () => {
    const modify = {
      type: "batchModify",
      modifies: [{ oid: 1001, order: ORDER.orders[0]! }],
    } as const
    const signed = withCloids(modify, OWNER, NONCE)
    expect(signed.modifies[0]).toMatchObject({ oid: 1001, order: { cloid: cloidOf(OWNER, NONCE, 0) } })
    expect(modify.modifies[0].order).not.toHaveProperty("cloid")
    expect(withoutCloids(signed)).toEqual(modify)
    expect(carriesCloids(modify)).toBe(true)
    expect(carriesCloids(ORDER)).toBe(true)
    expect(carriesCloids({ type: "cancel", cancels: [{ asset: 0, oid: 1 }] })).toBe(false)
  })

  test("an action that is no order action is left as it is", () => {
    const cancel: L1Action = { type: "cancel", cancels: [{ asset: 0, oid: 1 }] }
    expect(withoutCloids(cancel)).toBe(cancel)
  })
})
