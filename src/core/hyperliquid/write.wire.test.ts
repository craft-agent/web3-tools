import { describe, expect, test } from "bun:test"
import type { L1Action, UserAction } from "./action"
import { withCloids } from "./order.cloid"
import { plannedWire } from "./write.wire"

const ORDER: Extract<L1Action, { type: "order" }> = {
  type: "order",
  orders: [{ asset: 0, isBuy: true, price: "100", size: "1", reduceOnly: false, type: { limit: "Gtc" } }],
  grouping: "na",
}

const SEND: UserAction = { type: "usdSend", destination: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", amount: "4" }

describe("plannedWire", () => {
  test("an L1 action's is its wire without client order ids, the same for the action with them", () => {
    const wire = plannedWire(ORDER, "testnet")
    expect(JSON.parse(wire)).toMatchObject({ type: "order", grouping: "na" })
    expect(plannedWire(withCloids(ORDER, "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", 5), "testnet")).toBe(wire)
    expect(plannedWire(ORDER, "mainnet")).toBe(wire)
  })

  test("a user-signed action's holds a fixed placeholder for its nonce, so two plans of it are the same string", () => {
    expect(JSON.parse(plannedWire(SEND, "testnet"))).toEqual({
      destination: SEND.type === "usdSend" ? SEND.destination : "",
      amount: "4",
      time: 0,
      type: "usdSend",
      signatureChainId: "0x66eee",
      hyperliquidChain: "Testnet",
    })
    expect(plannedWire(SEND, "testnet")).toBe(plannedWire({ ...SEND }, "testnet"))
  })

  test("what is signed makes it differ: the amount, the kind of action and the network", () => {
    const base = plannedWire(SEND, "testnet")
    expect(plannedWire({ ...SEND, amount: "5" }, "testnet")).not.toBe(base)
    expect(plannedWire({ type: "usdClassTransfer", amount: "4", toPerp: true }, "testnet")).not.toBe(base)
    expect(plannedWire(SEND, "mainnet")).not.toBe(base)
  })

  test("an action the wire refuses is invalid_argument, as it is when it is signed", () => {
    expect(() => plannedWire({ ...SEND, amount: "1e3" }, "testnet")).toThrow("plain decimal number")
  })
})
