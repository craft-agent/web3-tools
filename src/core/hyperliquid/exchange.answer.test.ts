import { describe, expect, test } from "bun:test"
import { noneTookEffect, parseExchangeAnswer } from "./exchange.answer"

const CLOID = "0x0123456789abcdef0123456789abcdef"

function ok(response: unknown): unknown {
  return { status: "ok", response }
}

function cancel(...statuses: unknown[]): unknown {
  return ok({ type: "cancel", data: { statuses } })
}

function order(...statuses: unknown[]): unknown {
  return ok({ type: "order", data: { statuses } })
}

describe("parseExchangeAnswer", () => {
  test("an err is the venue's sentence", () => {
    expect(parseExchangeAnswer({ status: "err", response: "User or API Wallet 0xab does not exist." })).toEqual({
      kind: "refused",
      sentence: "User or API Wallet 0xab does not exist.",
    })
  })

  test("a cancel is one status per order, in order", () => {
    expect(parseExchangeAnswer(cancel("success", { error: "Order was never placed." }))).toEqual({
      kind: "cancel",
      statuses: [{ kind: "success" }, { kind: "error", message: "Order was never placed." }],
    })
  })

  test("an order is one status per order, whatever each is", () => {
    const answer = parseExchangeAnswer(
      order(
        { resting: { oid: 7, cloid: CLOID } },
        { resting: { oid: 8 } },
        { filled: { totalSz: "0.5", avgPx: "100.25", oid: 9 } },
        { error: "Insufficient margin" },
        "waitingForTrigger",
        "waitingForFill",
        "success",
      ),
    )
    expect(answer).toEqual({
      kind: "order",
      statuses: [
        { kind: "resting", oid: 7, cloid: CLOID },
        { kind: "resting", oid: 8, cloid: null },
        { kind: "filled", oid: 9, totalSz: "0.5", avgPx: "100.25", cloid: null },
        { kind: "error", message: "Insufficient margin" },
        { kind: "waitingForTrigger" },
        { kind: "waitingForFill" },
        { kind: "success" },
      ],
    })
  })

  test("a default response is done, with or without data", () => {
    expect(parseExchangeAnswer(ok({ type: "default" }))).toEqual({ kind: "done" })
    expect(parseExchangeAnswer(ok({ type: "default", data: { anything: 1 } }))).toEqual({ kind: "done" })
  })

  test("keys it does not read are ignored", () => {
    const answer = parseExchangeAnswer({
      status: "ok",
      extra: 1,
      response: { type: "cancel", more: [], data: { statuses: [{ error: "x", code: 3 }], other: null } },
    })
    expect(answer).toEqual({ kind: "cancel", statuses: [{ kind: "error", message: "x" }] })
  })

  test("an empty list of statuses is an answer", () => {
    expect(parseExchangeAnswer(cancel())).toEqual({ kind: "cancel", statuses: [] })
  })

  test.each([
    ["not an object", "ok"],
    ["null", null],
    ["a list", []],
    ["no status", { response: { type: "default" } }],
    ["another status", { status: "maybe", response: { type: "default" } }],
    ["an err whose response is no text", { status: "err", response: { type: "default" } }],
    ["an ok with no response", { status: "ok" }],
    ["an unknown response type", ok({ type: "twapOrder", data: {} })],
    ["a cancel with no data", ok({ type: "cancel" })],
    ["a cancel whose statuses are no list", ok({ type: "cancel", data: { statuses: "success" } })],
    ["a cancel status it does not know", cancel("success", "waitingForFill")],
    ["a cancel error with no text", cancel({ error: 3 })],
    ["an order status it does not know", order({ canceled: 1 })],
    ["a resting order with no id", order({ resting: { cloid: CLOID } })],
    ["a resting id that is no number", order({ resting: { oid: "7" } })],
    ["a filled order with no size", order({ filled: { avgPx: "1", oid: 1 } })],
  ])("%s is unreadable", (_label, json) => {
    expect(parseExchangeAnswer(json)).toBeUndefined()
  })
})

describe("noneTookEffect", () => {
  test("is true only for a list of statuses that are all errors", () => {
    const parse = (json: unknown) => noneTookEffect(parseExchangeAnswer(json)!)
    expect(parse(cancel({ error: "a" }, { error: "b" }))).toBe(true)
    expect(parse(order({ error: "a" }))).toBe(true)
    expect(parse(cancel({ error: "a" }, "success"))).toBe(false)
    expect(parse(order("waitingForTrigger"))).toBe(false)
    expect(parse(cancel())).toBe(false)
    expect(parse(ok({ type: "default" }))).toBe(false)
    expect(parse({ status: "err", response: "no" })).toBe(false)
  })
})
