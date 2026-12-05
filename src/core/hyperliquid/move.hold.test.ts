import { afterEach, describe, expect, test } from "bun:test"
import {
  advance,
  cleanMoveRigs,
  DEST,
  dropped,
  lost,
  makeMoveRig,
  perpOf,
  PURR_ID,
  sendArgs,
  spotOf,
  transferArgs,
  withdrawArgs,
  type MoveRig,
} from "./move.testing"
import { fakeLedgerDelta } from "./testing.history"
import { NONCE_WINDOW_MS } from "./write.moves"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

const SECOND_MS = 1000

const outcomes = async (rig: MoveRig) => (await rig.rows()).map((row) => [row.kind, row.outcome])

/** The requests for the account's own ledger at the venue, and where each starts. */
const lookups = (rig: MoveRig) =>
  rig.fake.requests
    .filter((request) => request.type === "userNonFundingLedgerUpdates")
    .map((request) => (request.body as { startTime: number }).startTime)

describe("an unanswered move that the venue's ledger shows with its nonce", () => {
  test.each([
    ["a withdrawal", () => withdrawArgs({ amount: "10" })],
    ["a send of a token from a standard account (a spotSend)", () => sendArgs({ token: PURR_ID, amount: "2.5" })],
  ])("%s is confirmed by the next move, which runs with a fresh nonce", async (_what, args) => {
    const rig = makeMoveRig()
    lost(rig)
    const first = await rig.invoke(args())
    expect(first.outcome).toBe("unknown")
    const [open] = await rig.rows()
    expect(open?.outcome).toBe("unknown")

    advance(rig, SECOND_MS)
    const second = await rig.invoke(transferArgs({ to: "spot", amount: "1" }))

    expect(second.outcome).toBe("confirmed")
    const rows = await rig.rows()
    expect(rows.map((row) => row.outcome)).toEqual(["confirmed", "confirmed"])
    expect(Number(rows[1]?.nonce)).toBeGreaterThan(Number(rows[0]?.nonce))
    expect(rig.fake.testnet.exchange.nonces(OWNER)).toEqual(rows.map((row) => Number(row.nonce)))
    expect(lookups(rig)).toEqual([Number(open?.nonce)])
  })

  test("a unified account's send of USDC and of a token, both a sendAsset, are found too", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(OWNER).setMode("unifiedAccount")
    lost(rig)
    await rig.invoke(sendArgs({ amount: "4" }))
    advance(rig, SECOND_MS)
    lost(rig)
    await rig.invoke(sendArgs({ token: PURR_ID, amount: "2" }))
    advance(rig, SECOND_MS)
    await rig.invoke(withdrawArgs())
    expect(await outcomes(rig)).toEqual([
      ["send", "confirmed"],
      ["send", "confirmed"],
      ["withdraw", "confirmed"],
    ])
    expect(new Set((await rig.rows()).map((row) => row.nonce)).size).toBe(3)
  })

  test("each open row of a kind that can be found is looked up on its own, oldest first, from its own nonce", async () => {
    const rig = makeMoveRig()
    lost(rig)
    await rig.invoke(withdrawArgs())
    advance(rig, SECOND_MS)
    lost(rig)
    await rig.invoke(sendArgs({ token: PURR_ID, amount: "2" }))
    advance(rig, SECOND_MS)
    const nonces = (await rig.rows()).map((row) => Number(row.nonce))
    await rig.invoke(transferArgs({ to: "spot", amount: "1" }))
    expect(lookups(rig)).toEqual(nonces)
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["confirmed", "confirmed", "confirmed"])
  })

  test("a withdrawal is found by its nonce, and its amount is the second check", async () => {
    const rig = makeMoveRig()
    dropped(rig)
    await rig.invoke(withdrawArgs({ amount: "10" }))
    const nonce = Number((await rig.rows())[0]?.nonce)
    const owner = rig.fake.testnet.account(OWNER)
    owner.addLedgerUpdate({ time: nonce, delta: fakeLedgerDelta("withdraw", { usdc: "9.0", nonce }) })
    advance(rig, SECOND_MS)
    await rig.invoke(transferArgs({ to: "spot", amount: "1" }))
    expect((await rig.rows())[0]?.outcome).toBe("rejected")
  })
})

describe("an unanswered move that the venue's ledger shows with no nonce", () => {
  test.each([
    ["a send of USDC from a standard account (an usdSend)", () => sendArgs({ amount: "4" }), "send", 1],
    ["a transfer", () => transferArgs({ to: "perp", amount: "7" }), "transfer", 0],
  ])(
    "%s is not found, so the next move takes its nonce, which the venue refuses as used",
    async (_what, args, kind, asked) => {
      const rig = makeMoveRig()
      lost(rig)
      await rig.invoke(args())
      advance(rig, SECOND_MS)

      await expect(rig.invoke(transferArgs({ to: "spot", amount: "1" }))).rejects.toMatchObject({
        code: "upstream_error",
        message: expect.stringContaining("Nonce was already used."),
      })

      expect(await outcomes(rig)).toEqual([
        [kind, "unknown"],
        ["transfer", "rejected"],
      ])
      expect(lookups(rig)).toHaveLength(asked)
    },
  )

  test("the venue's entry for it is never taken for it, however well its amount and parties agree", async () => {
    const rig = makeMoveRig()
    dropped(rig)
    await rig.invoke(sendArgs({ amount: "4" }))
    const [row] = await rig.rows()
    const owner = rig.fake.testnet.account(OWNER)
    owner.addLedgerUpdate({
      time: Number(row?.nonce),
      delta: fakeLedgerDelta("internalTransfer", {
        user: OWNER.toLowerCase(),
        destination: DEST.toLowerCase(),
        usdc: "4.0",
      }),
    })
    advance(rig, SECOND_MS)
    await rig.invoke(transferArgs({ to: "spot", amount: "1" }))
    expect((await rig.rows())[0]?.outcome).toBe("rejected")
  })
})

describe("an unanswered move that the venue's ledger does not show", () => {
  test("is retaken: the next move is signed with its nonce, and the venue taking it rejects the old row", async () => {
    const rig = makeMoveRig()
    dropped(rig)
    const first = await rig.invoke(withdrawArgs({ amount: "10" }))
    expect(first.outcome).toBe("unknown")
    expect(perpOf(rig)).toBe("100.0")
    const [open] = await rig.rows()

    advance(rig, SECOND_MS)
    const second = await rig.invoke(withdrawArgs({ amount: "20" }))

    expect(second.outcome).toBe("confirmed")
    const rows = await rig.rows()
    expect(rows.map((row) => row.outcome)).toEqual(["rejected", "confirmed"])
    expect(rows[1]?.nonce).toBe(open?.nonce)
    expect(rows[0]?.note).toContain("nonce was taken by a later move")
    expect(rows[1]?.hash).not.toBe(rows[0]?.hash)
    expect(perpOf(rig)).toBe("80")
    expect(rig.fake.testnet.exchange.nonces(OWNER)).toEqual([Number(open?.nonce)])
    expect(rig.posts().map((post) => (post.body as { nonce: number }).nonce)).toEqual([
      Number(open?.nonce),
      Number(open?.nonce),
    ])
  })

  test("a move that lands though its row cannot be matched makes the venue refuse the reused nonce: the new row is rejected and thrown, the old row stays unknown", async () => {
    const rig = makeMoveRig()
    lost(rig)
    await rig.invoke(withdrawArgs({ amount: "10" }))
    rig.fake.inject("testnet", "userNonFundingLedgerUpdates", { json: [] })

    advance(rig, SECOND_MS)
    await expect(rig.invoke(transferArgs({ to: "spot", amount: "1" }))).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining("Nonce was already used."),
    })

    expect(await outcomes(rig)).toEqual([
      ["withdraw", "unknown"],
      ["transfer", "rejected"],
    ])
    expect([spotOf(rig, 0), perpOf(rig)]).toEqual(["50", "90"])
  })

  test("a move the venue refuses leaves the old row open, and the next move takes the same nonce again", async () => {
    const rig = makeMoveRig()
    dropped(rig)
    await rig.invoke(withdrawArgs({ amount: "10" }))
    advance(rig, SECOND_MS)
    rig.fake.injectExchange("testnet", { json: { status: "err", response: "Try again later." } }, { once: true })
    await expect(rig.invoke(withdrawArgs({ amount: "20" }))).rejects.toMatchObject({ code: "upstream_error" })
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["unknown", "rejected"])

    advance(rig, SECOND_MS)
    await expect(rig.invoke(withdrawArgs({ amount: "30" }))).resolves.toMatchObject({ outcome: "confirmed" })
    const rows = await rig.rows()
    expect(rows.map((row) => row.outcome)).toEqual(["rejected", "rejected", "confirmed"])
    expect(new Set(rows.map((row) => row.nonce)).size).toBe(1)
    expect(perpOf(rig)).toBe("70")
  })

  test("a second withdrawal after a lost one that the ledger shows is a second withdrawal, signed afresh", async () => {
    const rig = makeMoveRig()
    lost(rig)
    await rig.invoke(withdrawArgs({ amount: "10" }))
    advance(rig, SECOND_MS)
    await rig.invoke(withdrawArgs({ amount: "10" }))
    expect(perpOf(rig)).toBe("80")
    expect(rig.fake.testnet.exchange.withdrawals()).toHaveLength(2)
  })

  test("the lowest nonce of the open rows is the one taken, and a row with another nonce is left as it is", async () => {
    const rig = makeMoveRig()
    dropped(rig)
    await rig.invoke(sendArgs({ amount: "2" }))
    const [first] = await rig.rows()
    advance(rig, SECOND_MS)
    rig.fake.inject("testnet", "userNonFundingLedgerUpdates", { json: [] }, { once: true })
    dropped(rig)
    await expect(rig.invoke(sendArgs({ amount: "3" }))).resolves.toMatchObject({ outcome: "unknown" })
    advance(rig, SECOND_MS)
    await rig.invoke(transferArgs({ to: "spot", amount: "1" }))
    const rows = await rig.rows()
    expect(rows.map((row) => row.outcome)).toEqual(["rejected", "rejected", "confirmed"])
    expect(rows.map((row) => row.nonce)).toEqual([first?.nonce, first?.nonce, first?.nonce])
  })
})
