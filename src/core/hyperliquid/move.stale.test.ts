import { afterEach, describe, expect, test } from "bun:test"
import { checkPin } from "../../entry/pin"
import {
  cleanMoveRigs,
  NEW_DEST,
  PURR_ID,
  sendArgs,
  transferArgs,
  withdrawArgs,
  makeMoveRig,
  type MoveRig,
} from "./move.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

const account = (rig: MoveRig) => rig.fake.testnet.account(OWNER)

/** Changes the venue at the third read of `type`: the gate reads it, `execute` reads it, and the lock reads it again. */
function moveUnderTheLock(rig: MoveRig, type: string, change: () => void): void {
  rig.beforeInfo = (read, count) => {
    if (read === type && count === 3) change()
  }
}

/** The call is stale, nothing was signed, recorded or posted, and the message says why. */
async function expectStale(rig: MoveRig, args: Record<string, unknown>, reason: string): Promise<void> {
  const error = await rig.invoke(args).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code: "stale" })
  expect((error as Error).message).toContain(reason)
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

const MOVED = "What the call was checked against changed, and it no longer passes: "

describe("a withdrawal's fee that moves between the prompt and the run", () => {
  test("a fee that rises above max_fee under the lock is stale, naming both, and nothing is posted", async () => {
    const rig = makeMoveRig()
    rig.beforeInfo = (type, count) => {
      if (type === "clearinghouseState" && count === 2) rig.evm.fee = 250_000n
    }
    await expectStale(
      rig,
      withdrawArgs({ max_fee: "200000" }),
      `${MOVED}Circle's forwarding fee to Base Sepolia is 0.25 USDC (250000 in USDC's smallest unit), more than the max_fee of 0.2 USDC (200000).`,
    )
  })

  test("a fee that rises but stays within max_fee posts, and the result's arrives is the fee read when the call was built", async () => {
    const rig = makeMoveRig()
    rig.beforeInfo = (type, count) => {
      if (type === "clearinghouseState" && count === 2) rig.evm.fee = 190_000n
    }
    const result = await rig.invoke(withdrawArgs({ max_fee: "200000" }))
    expect(result).toMatchObject({ outcome: "confirmed", arrives: "9.9" })
    expect(rig.posts()).toHaveLength(1)
  })

  test("a fee that can no longer be read under the lock fails the call as it fails, and nothing is posted", async () => {
    const rig = makeMoveRig()
    rig.beforeInfo = (type, count) => {
      if (type === "clearinghouseState" && count === 2) rig.evm.failure = { error: { code: -32000, message: "down" } }
    }
    await expect(rig.invoke(withdrawArgs())).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })
})

describe("an account's mode that flips between the prompt and the run is stale", () => {
  test.each([
    ["a withdrawal", () => withdrawArgs()],
    ["a send of USDC", () => sendArgs()],
    ["a send of a token", () => sendArgs({ token: PURR_ID })],
  ])("%s signs another action under another mode, so the approved one is not the one to run", async (_what, args) => {
    const rig = makeMoveRig()
    moveUnderTheLock(rig, "userAbstraction", () => account(rig).setMode("unifiedAccount"))
    await expectStale(rig, args(), "What was approved changed before the send could run. Nothing was sent.")
  })

  test("a transfer that would have nothing to move under the new mode is stale with that reason", async () => {
    const rig = makeMoveRig()
    moveUnderTheLock(rig, "userAbstraction", () => account(rig).setMode("portfolioMargin"))
    await expectStale(rig, transferArgs(), `${MOVED}${OWNER} keeps one balance for spot and perp`)
  })

  test("the pin refuses a mode that changed after the prompt as a new call would be, and nothing is posted", async () => {
    const rig = makeMoveRig()
    const approval = await rig.approve(withdrawArgs())
    account(rig).setMode("unifiedAccount")
    await expect(checkPin(rig.tool, withdrawArgs(), rig.ctx, approval.pin)).rejects.toMatchObject({ code: "stale" })
    expect(rig.posts()).toEqual([])
  })
})

describe("a balance that drops between the prompt and the run is stale", () => {
  test("a perp balance a withdrawal can no longer draw on", async () => {
    const rig = makeMoveRig()
    moveUnderTheLock(rig, "clearinghouseState", () => account(rig).setPerpState(null, { withdrawable: "5.0" }))
    await expectStale(rig, withdrawArgs(), `${MOVED}${OWNER} has 5 USDC free in its perp balance`)
  })

  test("a perp balance a send of USDC can no longer draw on, and a spot balance a token send and a transfer can not", async () => {
    const rig = makeMoveRig()
    moveUnderTheLock(rig, "clearinghouseState", () => account(rig).setPerpState(null, { withdrawable: "1.0" }))
    await expectStale(rig, sendArgs({ amount: "4" }), `${MOVED}${OWNER} has 1 USDC free in its perp balance`)
    const spot = makeMoveRig()
    moveUnderTheLock(spot, "spotClearinghouseState", () => account(spot).moveSpot(1, { units: -9n, scale: 0 }))
    await expectStale(
      spot,
      sendArgs({ token: PURR_ID, amount: "4" }),
      `${MOVED}${OWNER} has 1 of the token ${PURR_ID} free`,
    )
    const transfer = makeMoveRig()
    moveUnderTheLock(transfer, "spotClearinghouseState", () => account(transfer).moveSpot(0, { units: -45n, scale: 0 }))
    await expectStale(
      transfer,
      transferArgs({ to: "perp", amount: "10" }),
      `${MOVED}${OWNER} has 5 USDC free in its spot balance`,
    )
  })

  test("a balance that dropped but still covers the move posts", async () => {
    const rig = makeMoveRig()
    moveUnderTheLock(rig, "clearinghouseState", () => account(rig).setPerpState(null, { withdrawable: "30.0" }))
    expect((await rig.invoke(withdrawArgs())).outcome).toBe("confirmed")
  })
})

describe("a recipient that gets an account between the prompt and the run is stale", () => {
  test("the prompt said what opening it costs, and it no longer costs it", async () => {
    for (const args of [sendArgs({ to: NEW_DEST }), sendArgs({ to: NEW_DEST, token: PURR_ID })]) {
      const rig = makeMoveRig()
      moveUnderTheLock(rig, "userRole", () => rig.fake.testnet.account(NEW_DEST))
      await expectStale(rig, args, "Whether the recipient's account has to be opened changed")
    }
  })

  test("a recipient that already had an account and still has one is no reason to refuse", async () => {
    const rig = makeMoveRig()
    moveUnderTheLock(rig, "userRole", () => rig.fake.testnet.account(NEW_DEST))
    rig.fake.testnet.account(NEW_DEST)
    expect((await rig.invoke(sendArgs({ to: NEW_DEST }))).outcome).toBe("confirmed")
  })
})
