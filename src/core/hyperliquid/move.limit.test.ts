import { afterEach, describe, expect, test } from "bun:test"
import { withLedger } from "../ledger/store"
import { hashOf } from "../ledger/testing"
import { cleanMoveRigs, makeMoveRig, sendArgs, transferArgs, withdrawArgs, type MoveRig } from "./move.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

/** Adds a confirmed row of `kind` for `main` on testnet, made just now. */
async function seed(rig: MoveRig, kind: string, n: number): Promise<void> {
  await withLedger(
    rig.stateDir,
    () => rig.clock.now,
    async (ledger) => {
      const row = await ledger.add({
        family: "hyperliquid",
        chain: "testnet",
        sender: OWNER,
        recipient: "BTC",
        kind,
        token: null,
        amount: "1",
        hash: hashOf(n),
        nonce: String(rig.clock.now - 1000 + n),
        last_valid_height: null,
      })
      await ledger.settle(row.id, { outcome: "confirmed" })
    },
  )
}

const CAP = (limit: number, count: number) => `The sends_per_hour limit of ${limit} is reached: ${count} sends`

describe("sends_per_hour counts what leaves the wallet", () => {
  test.each([
    ["a withdrawal", () => withdrawArgs()],
    ["a send", () => sendArgs()],
  ])(
    "%s counts, and the next withdrawal or send is refused as rate_limited before anyone is asked",
    async (_what, first) => {
      const rig = makeMoveRig({ sends_per_hour: 1 })
      await rig.invoke(first())

      for (const args of [withdrawArgs({ amount: "11" }), sendArgs({ amount: "3" })]) {
        const approval = await rig.approve(args)
        expect(approval.refused).toMatchObject({
          code: "rate_limited",
          message: expect.stringContaining(CAP(1, 1)),
        })
        await expect(rig.invoke(args)).rejects.toMatchObject({ code: "rate_limited" })
      }
      expect(rig.posts()).toHaveLength(1)
      expect(await rig.rows()).toHaveLength(1)
    },
  )

  test("the refusal says when to try again, and the cap is a count over the last 60 minutes", async () => {
    const rig = makeMoveRig({ sends_per_hour: 1 })
    await rig.invoke(sendArgs())
    const error = await rig.invoke(sendArgs({ amount: "3" })).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: "rate_limited", details: { retry_after_s: 3600 } })
    rig.clock.now += 3_600_001
    rig.fake.now += 3_600_001
    await expect(rig.invoke(sendArgs({ amount: "3" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })

  test("a move whose answer was lost still counts: the funds may have left", async () => {
    const rig = makeMoveRig({ sends_per_hour: 1 })
    rig.fake.injectExchange("testnet", "lost", { once: true })
    expect((await rig.invoke(withdrawArgs())).outcome).toBe("unknown")
    await expect(rig.invoke(sendArgs())).rejects.toMatchObject({ code: "rate_limited" })
  })

  test("a rejected move does not count", async () => {
    const rig = makeMoveRig({ sends_per_hour: 1 })
    rig.fake.injectExchange("testnet", { json: { status: "err", response: "No." } }, { once: true })
    await expect(rig.invoke(sendArgs())).rejects.toMatchObject({ code: "upstream_error" })
    await expect(rig.invoke(sendArgs({ amount: "3" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })

  test("a transfer is not counted and not held to the cap, however many there are", async () => {
    const rig = makeMoveRig({ sends_per_hour: 1 })
    await rig.invoke(transferArgs({ to: "perp", amount: "1" }))
    await rig.invoke(transferArgs({ to: "perp", amount: "2" }))
    await rig.invoke(sendArgs())
    await expect(rig.invoke(transferArgs({ to: "spot", amount: "1" }))).resolves.toMatchObject({ outcome: "confirmed" })
    await expect(rig.invoke(sendArgs({ amount: "3" }))).rejects.toMatchObject({ code: "rate_limited" })
    expect((await rig.rows()).map((row) => row.kind)).toEqual(["transfer", "transfer", "send", "transfer"])
  })

  test("an order, a cancel, a reduce, a modify, a leverage and a margin change and a transfer are not counted", async () => {
    const rig = makeMoveRig({ sends_per_hour: 1 })
    const kinds = ["order", "cancel", "reduce", "modify", "leverage", "margin", "transfer"]
    for (const [index, kind] of kinds.entries()) await seed(rig, kind, index + 1)
    await expect(rig.invoke(withdrawArgs())).resolves.toMatchObject({ outcome: "confirmed" })
    await expect(rig.invoke(withdrawArgs({ amount: "11" }))).rejects.toMatchObject({ code: "rate_limited" })
  })

  test("a limit of 2 allows two moves of the kinds that count together, and refuses the third", async () => {
    const rig = makeMoveRig({ sends_per_hour: 2 })
    await rig.invoke(withdrawArgs())
    await rig.invoke(sendArgs())
    await expect(rig.invoke(withdrawArgs({ amount: "12" }))).rejects.toMatchObject({
      code: "rate_limited",
      message: expect.stringContaining(CAP(2, 2)),
    })
  })

  test("with no limit set nothing is refused for how many there were", async () => {
    const rig = makeMoveRig()
    for (let n = 1; n <= 4; n += 1) await rig.invoke(sendArgs({ amount: String(n) }))
    expect(await rig.rows()).toHaveLength(4)
  })
})
