import { afterEach, describe, expect, test } from "bun:test"
import { PURR_ID, cleanMoveRigs, makeMoveRig, sendArgs, transferArgs, withdrawArgs } from "./move.testing"

afterEach(cleanMoveRigs)

const LEAVE_OUT_FOR_SEND =
  "`chain` and `max_fee` are for a `withdraw`; a `send` takes `to`, `amount` and optionally `token`, so leave them out."
const LEAVE_OUT_FOR_TRANSFER =
  "`chain`, `max_fee` and `token` belong to other kinds; a `transfer` takes `to` and `amount` only, so leave them out."

describe("the arguments of web3_hyperliquid_move", () => {
  test.each([
    ["no network", withdrawArgs({ network: undefined })],
    ["a network that is not in the table", sendArgs({ network: "devnet" })],
    ["no kind", sendArgs({ kind: undefined })],
    ["a kind that is none of the three", sendArgs({ kind: "bridge" })],
    ["no amount", sendArgs({ amount: undefined })],
    ["an amount as a number", sendArgs({ amount: 10 })],
    ["an amount with an exponent", sendArgs({ amount: "1e3" })],
    ["a negative amount", sendArgs({ amount: "-1" })],
    ["an amount with leading zeros", sendArgs({ amount: "007" })],
    ["a max_fee as a number", withdrawArgs({ max_fee: 200000 })],
    ["a token as a number", sendArgs({ token: 1 })],
    ["an argument the tool does not take", sendArgs({ destination_dex: "spot" })],
    ["a url, which no call carries", sendArgs({ url: "https://example.invalid" })],
  ])("%s is invalid_argument, and nothing is asked of the venue", async (_what, args) => {
    const rig = makeMoveRig()
    await expect(rig.invoke(args)).rejects.toMatchObject({ code: "invalid_argument" })
    expect(rig.fake.requests).toEqual([])
    expect(rig.evm.requests).toEqual([])
  })

  test.each([
    [
      "a withdrawal with a token",
      withdrawArgs({ token: PURR_ID }),
      "`token` is for a `send`; a `withdraw` always moves USDC, so leave it out.",
    ],
    [
      "a withdrawal with no chain",
      withdrawArgs({ chain: undefined }),
      "A `withdraw` needs `chain`, `to` and `max_fee`.",
    ],
    [
      "a withdrawal with no recipient",
      withdrawArgs({ to: undefined }),
      "A `withdraw` needs `chain`, `to` and `max_fee`.",
    ],
    [
      "a withdrawal with no max_fee",
      withdrawArgs({ max_fee: undefined }),
      "A `withdraw` needs `chain`, `to` and `max_fee`.",
    ],
    ["a send with a chain", sendArgs({ chain: "base" }), LEAVE_OUT_FOR_SEND],
    ["a send with a max_fee", sendArgs({ max_fee: "1" }), LEAVE_OUT_FOR_SEND],
    [
      "a send with no destination",
      sendArgs({ to: undefined }),
      "A `send` needs `to`: the destination's Hyperliquid account.",
    ],
    [
      "a send of a token named by its name",
      sendArgs({ token: "PURR" }),
      "`token` must be a spot token's id, `0x` and 32 lower case hex digits, never a name.",
    ],
    [
      "a send of a token id in upper case",
      sendArgs({ token: "0x0000000000000000000000000000000A" }),
      "`token` must be a spot token's id, `0x` and 32 lower case hex digits, never a name.",
    ],
    ["a transfer with a chain", transferArgs({ chain: "base" }), LEAVE_OUT_FOR_TRANSFER],
    ["a transfer with a max_fee", transferArgs({ max_fee: "0" }), LEAVE_OUT_FOR_TRANSFER],
    ["a transfer with a token", transferArgs({ token: PURR_ID }), LEAVE_OUT_FOR_TRANSFER],
    [
      "a transfer with no balance",
      transferArgs({ to: undefined }),
      "A `transfer` needs `to` to be `perp` or `spot`: the balance the USDC moves to.",
    ],
    [
      "a transfer to an address",
      transferArgs({ to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" }),
      "A `transfer` needs `to` to be `perp` or `spot`: the balance the USDC moves to.",
    ],
  ])("%s is refused before anyone is asked and before the venue is", async (_what, args, message) => {
    const rig = makeMoveRig()
    const approval = await rig.approve(args)
    expect(approval.refused).toMatchObject({ code: "invalid_argument", message })
    await expect(rig.invoke(args)).rejects.toMatchObject({ code: "invalid_argument", message })
    expect(rig.fake.requests).toEqual([])
    expect(rig.evm.requests).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test.each([
    ["a max_fee with a point", "1.5"],
    ["a max_fee with a sign", "-1"],
    ["a max_fee with leading zeros", "0200000"],
    ["a max_fee in words", "free"],
    ["a max_fee that is empty", ""],
  ])("%s is refused as not digits", async (_what, max_fee) => {
    const rig = makeMoveRig()
    await expect(rig.invoke(withdrawArgs({ max_fee }))).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("max_fee must be a whole number of digits only"),
    })
    expect(rig.fake.requests).toEqual([])
  })

  test("a max_fee of 0 is taken as an argument, and is refused only when the fee is above it", async () => {
    const rig = makeMoveRig()
    rig.evm.fee = 0n
    await expect(rig.invoke(withdrawArgs({ max_fee: "0" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })
})
