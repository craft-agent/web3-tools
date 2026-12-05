import { afterEach, describe, expect, test } from "bun:test"
import { bytesToHex } from "@noble/curves/utils.js"
import { setTimeout as sleep } from "node:timers/promises"
import { ToolError } from "../errors"
import { holdsKeyMaterial } from "../signer/testing"
import type { WireAction } from "./action"
import { l1ActionHash, l1Digest } from "./action.prepare"
import { NO_SUCH_ORDER, type FakeExchangeFault } from "./testing"
import { OWNER } from "./write.fixtures"
import { planOf, venueRig, type VenueRig, type VenueRigOptions } from "./write.rig"

const POLL_MS = 2
const rigs: VenueRig[] = []

function rigOf(options?: VenueRigOptions): VenueRig {
  const rig = venueRig(options)
  rigs.push(rig)
  return rig
}

afterEach(async () => {
  await Promise.all(rigs.splice(0).map((rig) => rig.clean()))
})

async function thrown(promise: Promise<unknown>): Promise<ToolError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ToolError)
  return error as ToolError
}

describe("a venue write that the venue takes", () => {
  test("writes the row as unknown before the post, posts once, and settles it confirmed", async () => {
    const seen: string[][] = []
    const rig = rigOf({ beforePost: async () => void seen.push((await rig.rowsOnDisk()).map((row) => row.outcome)) })
    const result = await rig.run()

    expect(seen).toEqual([["unknown"]])
    expect(rig.posts()).toHaveLength(1)
    expect(result.outcome).toBe("confirmed")
    expect(result.answer).toEqual({ kind: "cancel", statuses: [{ kind: "success" }] })
    expect(result.row).toMatchObject({
      family: "hyperliquid",
      chain: "testnet",
      sender: OWNER,
      kind: "cancel",
      nonce: String(rig.clock.now),
      last_valid_height: null,
      outcome: "confirmed",
      note: null,
    })
    expect(await rig.rows()).toEqual([result.row])
    expect(rig.fake.testnet.account(OWNER).openOrdersAnswer(null)).toEqual([])
  })

  test("the fake recovers the wallet's address from what was posted: the bytes posted are the bytes signed", async () => {
    const rig = rigOf()
    const { row } = await rig.run()
    const body = rig.posts()[0]!.body as { action: WireAction; nonce: number; expiresAfter: number }

    expect(rig.fake.testnet.exchange.nonces(OWNER)).toEqual([rig.clock.now])
    const digest = l1Digest(l1ActionHash(body.action, body.nonce, null, body.expiresAfter), "testnet")
    expect(row.hash).toBe(`0x${bytesToHex(digest)}`)
    expect(body.nonce).toBe(Number(row.nonce))
  })

  test("a status that is an error is a result: some taking effect is confirmed, none is rejected without an error", async () => {
    const rig = rigOf()
    const both = planOf({
      type: "cancel",
      cancels: [
        { asset: 0, oid: 1001 },
        { asset: 0, oid: 4040 },
      ],
    })
    const mixed = await rig.run(both)
    expect(mixed.outcome).toBe("confirmed")
    expect(mixed.answer).toEqual({
      kind: "cancel",
      statuses: [{ kind: "success" }, { kind: "error", message: NO_SUCH_ORDER }],
    })
    expect(mixed.row.outcome).toBe("confirmed")

    const none = await rig.run()
    expect(none).toMatchObject({
      outcome: "rejected",
      answer: { kind: "cancel", statuses: [{ kind: "error", message: NO_SUCH_ORDER }] },
      row: { outcome: "rejected", note: "None of the action's orders took effect." },
    })
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["confirmed", "rejected"])
    expect(rig.posts()).toHaveLength(2)
  })
})

describe("a venue write that the venue refuses", () => {
  test("an err settles the row rejected and fails the call with the venue's sentence and the row's id", async () => {
    const rig = rigOf()
    rig.fake.testnet.exchange.inject({ json: { status: "err", response: "Cannot cancel: market is closed" } })
    const error = await thrown(rig.run())

    expect(error).toMatchObject({
      code: "upstream_error",
      message: "Hyperliquid testnet refused the action: Cannot cancel: market is closed. Nothing changed.",
    })
    const [row] = await rig.rows()
    expect(row).toMatchObject({ outcome: "rejected", note: "The venue refused the action." })
    expect(error.details).toEqual({ ledger_row: row!.id })
    expect(rig.posts()).toHaveLength(1)
  })

  test("the sentence is cut to 200 characters and a long run of hex digits is stripped", async () => {
    const hex = `0x${"ab".repeat(40)}`
    for (const [response, quoted] of [
      ["x".repeat(300), "x".repeat(200)],
      [`bad ${hex} signature`, "bad … signature"],
      ["", "it gave no reason"],
    ] as const) {
      const rig = rigOf()
      rig.fake.testnet.exchange.inject({ json: { status: "err", response } })
      const error = await thrown(rig.run())
      expect(error.message).toBe(`Hyperliquid testnet refused the action: ${quoted}. Nothing changed.`)
    }
  })

  test.each([
    [400, "upstream_error", "Hyperliquid testnet answered HTTP 400."],
    [422, "upstream_error", "Hyperliquid testnet answered HTTP 422."],
    [429, "rate_limited", "Hyperliquid testnet is rate limiting calls."],
  ] as const)("an HTTP %i settles the row rejected and throws, naming the network", async (status, code, message) => {
    const rig = rigOf()
    rig.fake.testnet.exchange.inject({ status, body: "from the venue" })
    const error = await thrown(rig.run())

    expect(error).toMatchObject({ code, message })
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ outcome: "rejected", note: "The venue did not take up the request." }])
  })
})

describe("a venue write with no answer to read", () => {
  const unanswered: [string, FakeExchangeFault][] = [
    ["an HTTP 500", { status: 500, body: null }],
    ["an HTTP 502", { status: 502 }],
    ["a body that is not JSON", { status: 200, body: "<html>hi</html>" }],
    ["a JSON of another shape", { json: { status: "ok", response: { type: "twapOrder" } } }],
    ["a JSON that is no object", { json: [1, 2] }],
    ["an answer lost after the action was applied", "lost"],
    ["a connection that failed before", "dropped"],
  ]

  test.each(unanswered)("%s is returned as unknown, once, with the row left unknown", async (_label, fault) => {
    const rig = rigOf()
    rig.fake.testnet.exchange.inject(fault)
    const result = await rig.run()

    expect(result).toMatchObject({ outcome: "unknown", answer: null, row: { outcome: "unknown", note: null } })
    expect(await rig.rows()).toEqual([result.row])
    expect(rig.posts()).toHaveLength(1)
  })

  test("a lost answer leaves the action applied, and the row still says unknown", async () => {
    const rig = rigOf()
    rig.fake.testnet.exchange.inject("lost")
    const result = await rig.run()
    expect(result.row.outcome).toBe("unknown")
    expect(rig.fake.testnet.account(OWNER).openOrdersAnswer(null)).toEqual([])
  })

  test("a cancellation while the venue is asked returns unknown, and the row stays so", async () => {
    const controller = new AbortController()
    const rig = rigOf({ signal: controller.signal })
    rig.fake.testnet.exchange.inject("timeout")
    const pending = rig.run()
    while (rig.posts().length === 0) await sleep(POLL_MS)
    controller.abort()

    expect(await pending).toMatchObject({ outcome: "unknown", answer: null, row: { outcome: "unknown" } })
    expect(rig.posts()).toHaveLength(1)
  })
})

describe("what a venue write shows", () => {
  test("no result or error of any outcome holds the signature, a key or the endpoint", async () => {
    const faults: (FakeExchangeFault | undefined)[] = [
      undefined,
      { status: 429 },
      { status: 500 },
      "lost",
      { json: { status: "err", response: "refused" } },
    ]
    for (const fault of faults) {
      const rig = rigOf()
      if (fault) rig.fake.testnet.exchange.inject(fault)
      const outcome = await rig.run().then(
        (result) => result,
        (error: unknown) => error as ToolError,
      )
      const { signature } = rig.posts()[0]!.body as { signature: { r: string; s: string } }
      const text = [
        outcome instanceof ToolError ? [outcome.message, JSON.stringify(outcome), String(outcome.cause)] : [],
        JSON.stringify(outcome),
        JSON.stringify(await rig.rows()),
      ].join("\n")
      for (const leaked of [signature.r, signature.s, "api.hyperliquid", "/exchange"])
        expect(text).not.toContain(leaked)
      expect(holdsKeyMaterial(outcome)).toBe(false)
    }
  })
})
