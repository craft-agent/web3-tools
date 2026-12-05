import { afterEach, describe, expect, test } from "bun:test"
import { advance, cleanMoveRigs, DEST, dropped, makeMoveRig, PURR_ID, sendArgs, transferArgs } from "./move.testing"
import { fakeLedgerDelta } from "./testing.history"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

const SECOND_MS = 1000

describe("what the venue booked for another move does not settle a row", () => {
  /** A `spotSend` of 2 PURR to DEST whose post was dropped, and the booked entry `changes` make of what another client's identical move would leave. */
  async function elsewhere(changes: Record<string, unknown>, time = 0): Promise<string | null | undefined> {
    const rig = makeMoveRig()
    dropped(rig)
    await rig.invoke(sendArgs({ token: PURR_ID, amount: "2" }))
    const nonce = Number((await rig.rows())[0]?.nonce)
    rig.fake.testnet.account(OWNER).addLedgerUpdate({
      time: nonce + time,
      delta: fakeLedgerDelta("spotTransfer", {
        token: "PURR",
        amount: "2.0",
        user: OWNER.toLowerCase(),
        destination: DEST.toLowerCase(),
        nonce,
        ...changes,
      }),
    })
    advance(rig, SECOND_MS)
    await rig.invoke(transferArgs({ to: "spot", amount: "1" }))
    return (await rig.rows())[0]?.outcome
  }

  test("the same entry with the row's own nonce settles it: the control of the cases below", async () => {
    expect(await elsewhere({})).toBe("confirmed")
  })

  test("another client's identical move has the right amount and recipient and another nonce: the row goes to takeover", async () => {
    expect(await elsewhere({ nonce: undefined }, 5)).toBe("rejected")
    expect(await elsewhere({ nonce: 1 }, 5)).toBe("rejected")
    expect(await elsewhere({}, 5)).toBe("confirmed")
  })

  test("an entry with a nonce that is not the row's, whatever its time, does not settle it", async () => {
    const rig = makeMoveRig()
    dropped(rig)
    await rig.invoke(sendArgs({ token: PURR_ID, amount: "2" }))
    const nonce = Number((await rig.rows())[0]?.nonce)
    const owner = rig.fake.testnet.account(OWNER)
    const entry = { token: "PURR", amount: "2.0", user: OWNER.toLowerCase(), destination: DEST.toLowerCase() }
    owner.addLedgerUpdate({ time: nonce + 3, delta: fakeLedgerDelta("spotTransfer", { ...entry, nonce: nonce + 3 }) })
    owner.addLedgerUpdate({ time: nonce + 4, delta: fakeLedgerDelta("send", { ...entry, nonce: nonce - 1 }) })
    owner.addLedgerUpdate({ time: nonce + 5, delta: fakeLedgerDelta("spotTransfer", { ...entry, nonce: undefined }) })
    advance(rig, SECOND_MS)
    await rig.invoke(transferArgs({ to: "spot", amount: "1" }))
    expect((await rig.rows())[0]?.outcome).toBe("rejected")
  })

  test("the row's nonce is not enough on its own: the amount, the sender, the delta type and the time must fit", async () => {
    for (const changes of [{ amount: "3.0" }, { user: `0x${"34".repeat(20)}` }]) {
      expect(await elsewhere(changes)).toBe("rejected")
    }
    expect(await elsewhere({}, -1)).toBe("rejected")
    const rig = makeMoveRig()
    dropped(rig)
    await rig.invoke(sendArgs({ token: PURR_ID, amount: "2" }))
    const nonce = Number((await rig.rows())[0]?.nonce)
    const owner = rig.fake.testnet.account(OWNER)
    for (const type of ["internalTransfer", "accountClassTransfer", "withdraw"]) {
      owner.addLedgerUpdate({
        time: nonce,
        delta: fakeLedgerDelta(type, { user: OWNER.toLowerCase(), amount: "2.0", usdc: "2.0", nonce }),
      })
    }
    advance(rig, SECOND_MS)
    await rig.invoke(transferArgs({ to: "spot", amount: "1" }))
    expect((await rig.rows())[0]?.outcome).toBe("rejected")
  })
})
