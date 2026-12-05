import { afterEach, describe, expect, test } from "bun:test"
import { cleanMoveRigs, makeMoveRig, perpOf, sendArgs, transferArgs, withdrawArgs } from "./move.testing"
import { UNKNOWN_MOVE_NOTE } from "./move.result"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

describe("a move with no answer", () => {
  test("is unknown with its fixed note: the row stays open, the hash is returned, and one post was made", async () => {
    const rig = makeMoveRig()
    rig.fake.injectExchange("testnet", "dropped", { once: true })

    const result = await rig.invoke(withdrawArgs())

    expect(result).toMatchObject({
      kind: "withdraw",
      outcome: "unknown",
      arrives: "9.9",
      note: UNKNOWN_MOVE_NOTE,
      account: OWNER,
    })
    const rows = await rig.rows()
    expect(rows).toMatchObject([{ kind: "withdraw", outcome: "unknown", id: result.ledger_row, hash: result.hash }])
    expect(rig.posts()).toHaveLength(1)
    expect(perpOf(rig)).toBe("100.0")
  })

  test("the note says the move may have been taken, where to see whether it was, and that the next move is signed so at most one is", () => {
    expect(UNKNOWN_MOVE_NOTE).toContain("may or may not have been taken")
    expect(UNKNOWN_MOVE_NOTE).toContain("web3_hyperliquid_read, method ledger")
    expect(UNKNOWN_MOVE_NOTE).toContain("(method account)")
    expect(UNKNOWN_MOVE_NOTE).toContain("signed so that at most one of the two can be taken")
    expect(UNKNOWN_MOVE_NOTE).not.toMatch(/https?:|\d+(\.\d+)? USDC/)
  })

  test("a lost answer of an applied move is the same: nothing in the reply says it was taken", async () => {
    const rig = makeMoveRig()
    rig.fake.injectExchange("testnet", "lost", { once: true })
    const result = await rig.invoke(sendArgs({ amount: "4" }))
    expect(result).toMatchObject({ outcome: "unknown", arrives: null, note: UNKNOWN_MOVE_NOTE })
    expect(perpOf(rig)).toBe("96")
  })

  test("a reply of another shape, a server error and a body that is no JSON leave it unknown", async () => {
    const faults = [
      { json: { status: "weird" } },
      { json: ["ok"] },
      { status: 500 },
      { status: 503, body: "Service Unavailable" },
      { status: 200, body: "not json" },
    ] as const
    for (const fault of faults) {
      const rig = makeMoveRig()
      rig.fake.injectExchange("testnet", fault, { once: true })
      expect((await rig.invoke(transferArgs())).outcome, JSON.stringify(fault)).toBe("unknown")
      expect(rig.posts()).toHaveLength(1)
      expect(await rig.rows()).toMatchObject([{ outcome: "unknown" }])
    }
  })

  test("a withdrawal's result still says what arrives, and a send's and a transfer's say nothing of it", async () => {
    const arrives = async (args: Record<string, unknown>) => {
      const rig = makeMoveRig()
      rig.fake.injectExchange("testnet", "dropped", { once: true })
      return (await rig.invoke(args)).arrives
    }
    expect(await arrives(withdrawArgs({ amount: "5" }))).toBe("4.9")
    expect(await arrives(sendArgs({ amount: "5" }))).toBeNull()
    expect(await arrives(transferArgs())).toBeNull()
  })
})

describe("a move the venue refuses", () => {
  test("an answer of err fails the call quoting the venue's sentence as data, and the row is rejected", async () => {
    const rig = makeMoveRig()
    rig.fake.injectExchange(
      "testnet",
      { json: { status: "err", response: "Cannot take this move now." } },
      { once: true },
    )

    await expect(rig.invoke(sendArgs())).rejects.toMatchObject({
      code: "upstream_error",
      message: "Hyperliquid testnet refused the action: Cannot take this move now.. Nothing changed.",
    })

    expect(await rig.rows()).toMatchObject([
      { kind: "send", outcome: "rejected", note: "The venue refused the action." },
    ])
    expect(rig.posts()).toHaveLength(1)
  })

  test("a request the venue did not take up (an HTTP 4xx) is the same: rejected and thrown", async () => {
    const rig = makeMoveRig()
    rig.fake.injectExchange("testnet", { status: 429, body: "Too many requests" }, { once: true })
    await expect(rig.invoke(withdrawArgs())).rejects.toMatchObject({ code: "rate_limited" })
    expect(await rig.rows()).toMatchObject([{ kind: "withdraw", outcome: "rejected" }])
  })
})
