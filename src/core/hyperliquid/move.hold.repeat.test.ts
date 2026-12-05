import { afterEach, describe, expect, test } from "bun:test"
import { isoTimeMs } from "../time"
import { advance, cleanMoveRigs, dropped, makeMoveRig, perpOf, withdrawArgs, type MoveRig } from "./move.testing"
import { NONCE_WINDOW_MS } from "./write.moves"

afterEach(cleanMoveRigs)

const SECOND_MS = 1000

describe("the very same move again while the earlier one is open", () => {
  /** A withdrawal of 10 whose post was dropped, and the stale refusal of the same call a second later. */
  async function repeated(): Promise<{
    rig: MoveRig
    error: unknown
    open: { id: string; hash: string; nonce: string }
  }> {
    const rig = makeMoveRig()
    dropped(rig)
    await rig.invoke(withdrawArgs({ amount: "10" }))
    const [open] = await rig.rows()
    advance(rig, SECOND_MS)
    const error = await rig.invoke(withdrawArgs({ amount: "10" })).catch((caught: unknown) => caught)
    return { rig, error, open: { id: open!.id, hash: open!.hash, nonce: open!.nonce! } }
  }

  test("is stale before any row is written, and says when it can be made again, in the message and in the details", async () => {
    const { rig, error, open } = await repeated()
    const after = isoTimeMs(Number(open.nonce) + NONCE_WINDOW_MS)

    expect(error).toMatchObject({
      code: "stale",
      message: `This is the very move an earlier call of this wallet on Hyperliquid testnet signed and got no answer for (hash ${open.hash}). Nothing was posted, since a hash the ledger has seen is never posted again. Read the account's ledger and balances with web3_hyperliquid_read (methods ledger and account) to see whether it was taken. The same move can be made again after ${after}, when the earlier one can no longer be taken.`,
      details: { ledger_row: open.id, hash: open.hash, try_again_after: after },
    })
    expect((error as Error).message).not.toMatch(/change the amount|recipient to make/)
    expect(rig.posts()).toHaveLength(1)
    expect((await rig.rows()).map((row) => [row.kind, row.outcome])).toEqual([["withdraw", "unknown"]])
  })

  test("after that time the earlier row is rejected, without a lookup, and the same move posts with a fresh nonce", async () => {
    const { rig, open } = await repeated()
    advance(rig, NONCE_WINDOW_MS - SECOND_MS)
    await expect(rig.invoke(withdrawArgs({ amount: "10" }))).rejects.toMatchObject({ code: "stale" })

    advance(rig, SECOND_MS + 1)
    const result = await rig.invoke(withdrawArgs({ amount: "10" }))

    expect(result.outcome).toBe("confirmed")
    const rows = await rig.rows()
    expect(rows.map((row) => row.outcome)).toEqual(["rejected", "confirmed"])
    expect(rows[0]?.note).toContain("past the venue's window")
    expect(Number(rows[1]?.nonce)).toBeGreaterThan(Number(open.nonce) + NONCE_WINDOW_MS)
    expect(rows[1]?.hash).not.toBe(open.hash)
    expect(rig.posts()).toHaveLength(2)
    expect(perpOf(rig)).toBe("90")
  })
})
