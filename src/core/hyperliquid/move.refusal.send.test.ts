import { afterEach, describe, expect, test } from "bun:test"
import { HYPERLIQUID_BRIDGE_ADDRESSES } from "../chains/evm"
import {
  cleanMoveRigs,
  DEST,
  makeMoveRig,
  NEW_DEST,
  PURR_ID,
  sendArgs,
  spotOf,
  transferArgs,
  type MoveRig,
} from "./move.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

/** The call is refused as `code` with `message` in its text, by the gate before anyone is asked and by a bare call, and nothing is posted or recorded. */
async function expectRefused(rig: MoveRig, args: Record<string, unknown>, code: string, message: string) {
  const approval = await rig.approve(args)
  expect(approval.refused).toMatchObject({ code, message: expect.stringContaining(message) })
  const error = await rig.invoke(args).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code, message: expect.stringContaining(message) })
  expect(rig.posts()).toEqual([])
  expect(await rig.rows()).toEqual([])
}

const USDC_OPENING =
  "The recipient has no account on this network, and opening it costs 1 USDC, taken from the amount of a USDC send from the perp balance, so the amount must be more than 1."

describe("a send the gate refuses", () => {
  test("a destination that is a name, the sender itself, the zero address or the venue's old bridge", async () => {
    const rig = makeMoveRig()
    await expectRefused(rig, sendArgs({ to: "vitalik.eth" }), "invalid_argument", "must be a 0x address, not a name")
    await expectRefused(
      rig,
      sendArgs({ to: OWNER.toLowerCase() }),
      "invalid_argument",
      "The recipient is the sending wallet itself; a send to oneself moves nothing.",
    )
    await expectRefused(
      rig,
      sendArgs({ to: `0x${"0".repeat(40)}` }),
      "invalid_argument",
      "The recipient is the zero address, where funds are burned; give the address that should receive them.",
    )
    for (const { address } of HYPERLIQUID_BRIDGE_ADDRESSES) {
      await expectRefused(
        rig,
        sendArgs({ to: address }),
        "invalid_argument",
        "The recipient is Hyperliquid's deprecated deposit bridge, and funds sent there are lost; give the address of a wallet.",
      )
    }
  })

  test("a token id the spot listing does not hold is not found, and nothing is asked beyond the listing", async () => {
    const rig = makeMoveRig()
    const id = "0x0000000000000000000000000000ffff"
    await expectRefused(
      rig,
      sendArgs({ token: id }),
      "not_found",
      `Hyperliquid testnet's spot listing has no token with the id ${id}; web3_hyperliquid_read method spots lists the tokens.`,
    )
    expect(rig.fake.requests.map((request) => request.type)).toEqual(["spotMetaAndAssetCtxs", "spotMetaAndAssetCtxs"])
  })

  test("a token that no pair lists is not found: the listing is the pairs' tokens", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.addToken({ name: "LONER", index: 9 })
    await expectRefused(
      rig,
      sendArgs({ token: "0x0000000000000000000000000000000a" }),
      "not_found",
      "no token with the id",
    )
  })

  test("USDC named by its own id is USDC: a usdSend from the perp balance, never a spotSend", async () => {
    const rig = makeMoveRig()
    const usdcHexId = "0x6d1e7cde53ba9467b783cb7c530ce054"
    await rig.invoke(sendArgs({ token: usdcHexId }))
    expect(rig.posts()).toHaveLength(1)
    expect((rig.posts()[0]?.body as { action: { type: string } }).action.type).toBe("usdSend")
  })

  test("an amount finer than the token, or than 8 decimals, or none, is refused, never rounded", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.addToken({ name: "COARSE", index: 5, weiDecimals: 2 })
    rig.fake.testnet.addPair({ base: "COARSE", quote: "USDC", index: 108 })
    const coarse = "0x00000000000000000000000000000006"
    await expectRefused(
      rig,
      sendArgs({ token: coarse, amount: "0.123" }),
      "invalid_argument",
      "The amount has more decimal places than the token: it has 2 decimals, and amounts are never rounded.",
    )
    await expectRefused(
      rig,
      sendArgs({ amount: "1.000000001" }),
      "invalid_argument",
      "The amount has more decimal places than the token: it has 8 decimals, and amounts are never rounded.",
    )
    await expectRefused(rig, sendArgs({ amount: "0.00" }), "invalid_argument", "The amount must be more than 0.")
  })

  test("a USDC send to an account that has to be opened must be more than 1: the opening takes 1 out of it", async () => {
    const rig = makeMoveRig()
    await expectRefused(rig, sendArgs({ to: NEW_DEST, amount: "1" }), "invalid_argument", USDC_OPENING)
    await expectRefused(rig, sendArgs({ to: NEW_DEST, amount: "0.5" }), "invalid_argument", USDC_OPENING)
    await expect(rig.invoke(sendArgs({ to: NEW_DEST, amount: "1.00000001" }))).resolves.toMatchObject({
      outcome: "confirmed",
    })
    await expect(rig.invoke(sendArgs({ to: DEST, amount: "1" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })
})

describe("what a send must find free", () => {
  test("a USDC send from a standard account draws on the perp balance, exactly", async () => {
    const rig = makeMoveRig()
    await expectRefused(
      rig,
      sendArgs({ amount: "100.00000001" }),
      "invalid_argument",
      `${OWNER} has 100 USDC free in its perp balance on Hyperliquid testnet, less than the 100.00000001 USDC to send. Move less.`,
    )
    await expect(rig.invoke(sendArgs({ amount: "100" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })

  test("a token send from a standard account draws on the spot balance of the token, and the opening 1 USDC beside it on its USDC", async () => {
    const rig = makeMoveRig()
    await expectRefused(
      rig,
      sendArgs({ token: PURR_ID, amount: "10.00000001" }),
      "invalid_argument",
      `${OWNER} has 10 of the token ${PURR_ID} free in its spot balance on Hyperliquid testnet, less than the 10.00000001 of the token ${PURR_ID} to send. Move less.`,
    )
    rig.fake.testnet.account(OWNER).moveSpot(0, { units: -50n, scale: 0 })
    await expectRefused(
      rig,
      sendArgs({ token: PURR_ID, amount: "1", to: NEW_DEST }),
      "invalid_argument",
      `has 0 USDC free in its spot balance on Hyperliquid testnet, less than the 1 USDC beside it for opening the recipient's account. Move less.`,
    )
    await expect(rig.invoke(sendArgs({ token: PURR_ID, amount: "1", to: DEST }))).resolves.toMatchObject({
      outcome: "confirmed",
    })
  })

  test("a unified account's USDC send must cover the amount and, to open an account, 1 USDC beside it, from its one balance", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(OWNER).setMode("unifiedAccount")
    await expectRefused(
      rig,
      sendArgs({ amount: "50", to: NEW_DEST }),
      "invalid_argument",
      "has 50 USDC free in its spot balance on Hyperliquid testnet, less than the 50 USDC to send and the 1 USDC beside it for opening the recipient's account. Move less.",
    )
    await expect(rig.invoke(sendArgs({ amount: "49", to: NEW_DEST }))).resolves.toMatchObject({ outcome: "confirmed" })
    expect(spotOf(rig, 0)).toBe("0")
  })

  test("a unified account is held to what is available after maintenance, for its token as for USDC", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(OWNER).setMode("portfolioMargin").setAvailableAfterMaintenance(1, "3.0")
    await expectRefused(
      rig,
      sendArgs({ token: PURR_ID, amount: "3.5" }),
      "invalid_argument",
      `has 3 of the token ${PURR_ID} free in its spot balance`,
    )
    await expect(rig.invoke(sendArgs({ token: PURR_ID, amount: "3" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })
})

describe("a transfer the gate refuses", () => {
  test("under a unified or portfolio-margin account there is nothing to move between spot and perp", async () => {
    for (const mode of ["unifiedAccount", "portfolioMargin"]) {
      const rig = makeMoveRig()
      rig.fake.testnet.account(OWNER).setMode(mode)
      await expectRefused(
        rig,
        transferArgs({ to: "perp" }),
        "invalid_argument",
        `${OWNER} keeps one balance for spot and perp on Hyperliquid testnet (a unified or portfolio-margin account), so there is nothing to transfer between them.`,
      )
    }
  })

  test("the balance the USDC leaves must hold the amount, exactly", async () => {
    const rig = makeMoveRig()
    await expectRefused(
      rig,
      transferArgs({ to: "perp", amount: "50.000001" }),
      "invalid_argument",
      `${OWNER} has 50 USDC free in its spot balance on Hyperliquid testnet, less than the 50.000001 USDC to transfer. Move less.`,
    )
    await expectRefused(
      rig,
      transferArgs({ to: "spot", amount: "100.000001" }),
      "invalid_argument",
      `${OWNER} has 100 USDC free in its perp balance on Hyperliquid testnet, less than the 100.000001 USDC to transfer. Move less.`,
    )
    await expect(rig.invoke(transferArgs({ to: "perp", amount: "50" }))).resolves.toMatchObject({
      outcome: "confirmed",
    })
  })

  test("an amount with more than 6 decimals is refused", async () => {
    const rig = makeMoveRig()
    await expectRefused(
      rig,
      transferArgs({ amount: "1.0000001" }),
      "invalid_argument",
      "The amount has more decimal places than the token: it has 6 decimals, and amounts are never rounded.",
    )
  })
})
