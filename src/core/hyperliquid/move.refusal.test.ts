import { afterEach, describe, expect, test } from "bun:test"
import { HYPERLIQUID_BRIDGE_ADDRESSES } from "../chains/evm"
import { cleanMoveRigs, makeMoveRig, perpOf, withdrawArgs, type MoveRig } from "./move.testing"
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

describe("a withdrawal the gate refuses", () => {
  test("a chain that does not pair with the network, or that CCTP does not serve, lists the chains that do", async () => {
    const rig = makeMoveRig()
    const testnet = "sepolia, avalanche-fuji, optimism-sepolia, arbitrum-sepolia, base-sepolia, polygon-amoy"
    const mainnet = "ethereum, avalanche, optimism, arbitrum, base, polygon"
    await expectRefused(
      rig,
      withdrawArgs({ chain: "base" }),
      "invalid_argument",
      `The chain "base" is not one a withdrawal from Hyperliquid testnet can go to; the chains are ${testnet}.`,
    )
    await expectRefused(
      rig,
      withdrawArgs({ network: "mainnet", chain: "base-sepolia" }),
      "invalid_argument",
      `The chain "base-sepolia" is not one a withdrawal from Hyperliquid can go to; the chains are ${mainnet}.`,
    )
    await expectRefused(rig, withdrawArgs({ chain: "bnb-testnet" }), "invalid_argument", testnet)
    expect(rig.evm.requests).toEqual([])
  })

  test("a recipient that is a name, the zero address or the venue's old bridge", async () => {
    const rig = makeMoveRig()
    await expectRefused(
      rig,
      withdrawArgs({ to: "vitalik.eth" }),
      "invalid_argument",
      "The recipient must be a 0x address, not a name; give the address.",
    )
    await expectRefused(
      rig,
      withdrawArgs({ to: `0x${"0".repeat(40)}` }),
      "invalid_argument",
      "The recipient is the zero address, where funds are burned; give the address that should receive them.",
    )
    for (const [chain, bridge] of [
      ["arbitrum-sepolia", HYPERLIQUID_BRIDGE_ADDRESSES[1]!],
      ["arbitrum", HYPERLIQUID_BRIDGE_ADDRESSES[0]!],
    ] as const) {
      await expectRefused(
        makeMoveRig(),
        withdrawArgs({
          chain,
          network: chain === "arbitrum" ? "mainnet" : "testnet",
          to: bridge.address.toLowerCase(),
        }),
        "invalid_argument",
        "The recipient is Hyperliquid's deprecated deposit bridge, and funds sent there are lost; give the address of a wallet.",
      )
    }
  })

  test("a recipient with capitals that are not its checksum is refused, and the wallet's own address is the usual recipient", async () => {
    const rig = makeMoveRig()
    await expectRefused(
      rig,
      withdrawArgs({ to: "0x90F79bf6EB2c4f870365E785982E1f101E9b3b5a" }),
      "invalid_argument",
      "capitals that do not match its EIP-55 checksum",
    )
    await expect(rig.invoke(withdrawArgs({ to: OWNER }))).resolves.toMatchObject({ outcome: "confirmed" })
  })

  test("an amount with more than 6 decimals, or none, is refused whatever the venue lists", async () => {
    const rig = makeMoveRig()
    await expectRefused(
      rig,
      withdrawArgs({ amount: "10.0000001" }),
      "invalid_argument",
      "The amount has more decimal places than the token: it has 6 decimals, and amounts are never rounded.",
    )
    await expectRefused(rig, withdrawArgs({ amount: "0" }), "invalid_argument", "The amount must be more than 0.")
  })

  test("a fee above max_fee is refused naming both, in USDC and in its smallest unit", async () => {
    const rig = makeMoveRig()
    rig.evm.fee = 150_000n
    await expectRefused(
      rig,
      withdrawArgs({ max_fee: "149999" }),
      "invalid_argument",
      "Circle's forwarding fee to Base Sepolia is 0.15 USDC (150000 in USDC's smallest unit), more than the max_fee of 0.149999 USDC (149999). Raise max_fee, or try again later.",
    )
    await expect(rig.invoke(withdrawArgs({ max_fee: "150000" }))).resolves.toMatchObject({ arrives: "9.85" })
  })

  test("an amount that does not exceed the fee is refused: nothing would arrive", async () => {
    const rig = makeMoveRig()
    rig.evm.fee = 100_000n
    await expectRefused(
      rig,
      withdrawArgs({ amount: "0.1" }),
      "invalid_argument",
      "The amount 0.1 USDC is not more than Circle's forwarding fee to Base Sepolia, 0.1 USDC, which comes out of it, so nothing would arrive. Withdraw more.",
    )
    await expectRefused(rig, withdrawArgs({ amount: "0.05" }), "invalid_argument", "so nothing would arrive")
    await expect(rig.invoke(withdrawArgs({ amount: "0.100001" }))).resolves.toMatchObject({ arrives: "0.000001" })
  })

  test("a fee that cannot be read is thrown naming HyperEVM and no endpoint, and so is a revert", async () => {
    for (const failure of [
      { error: { code: -32000, message: "down" } },
      { error: { code: 3, message: "execution reverted", data: "0x" } },
    ]) {
      const rig = makeMoveRig()
      rig.evm.failure = failure
      const approval = await rig.approve(withdrawArgs())
      expect(approval.refused).toMatchObject({
        code: "upstream_error",
        message: expect.stringContaining("HyperEVM Testnet"),
      })
      expect(String(approval.refused)).not.toMatch(/https?:|rpc\.hyperliquid/)
      expect(rig.posts()).toEqual([])
    }
  })
})

describe("what a withdrawal must leave free", () => {
  test("a standard account's perp balance must hold the amount and 0.05 USDC more, to the cent", async () => {
    const rig = makeMoveRig()
    await expectRefused(
      rig,
      withdrawArgs({ amount: "99.96", max_fee: "100000" }),
      "invalid_argument",
      `${OWNER} has 100 USDC free in its perp balance on Hyperliquid testnet, less than the 99.96 USDC to withdraw and the 0.05 USDC the venue takes for running the burn. Move less.`,
    )
    await expect(rig.invoke(withdrawArgs({ amount: "99.95" }))).resolves.toMatchObject({ outcome: "confirmed" })
    expect(perpOf(rig)).toBe("0.05")
  })

  test("a unified account's spot USDC less its hold must", async () => {
    const rig = makeMoveRig()
    const owner = rig.fake.testnet.account(OWNER).setMode("unifiedAccount")
    owner.addBalance("USDC", { total: "10.0", hold: "5.0", token: 0 })
    await expectRefused(
      rig,
      withdrawArgs({ amount: "55.96" }),
      "invalid_argument",
      "has 55 USDC free in its spot balance on Hyperliquid testnet, less than the 55.96 USDC to withdraw",
    )
    await expect(rig.invoke(withdrawArgs({ amount: "54.95" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })

  test("a unified account is held to what the venue says is available after maintenance, where it says", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(OWNER).setMode("portfolioMargin").setAvailableAfterMaintenance(0, "20.0")
    await expectRefused(
      rig,
      withdrawArgs({ amount: "19.96" }),
      "invalid_argument",
      "has 20 USDC free in its spot balance on Hyperliquid testnet, less than the 19.96 USDC to withdraw",
    )
    await expect(rig.invoke(withdrawArgs({ amount: "19.95" }))).resolves.toMatchObject({ outcome: "confirmed" })
    rig.fake.testnet.account(OWNER).setAvailableAfterMaintenance(0, "900.0")
    await expect(rig.invoke(withdrawArgs({ amount: "5", chain: "sepolia" }))).resolves.toMatchObject({
      outcome: "confirmed",
    })
  })

  test("a standard account's figure after maintenance, which it does not have, is not read", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(OWNER).setAvailableAfterMaintenance(0, "1.0")
    await expect(rig.invoke(withdrawArgs({ amount: "50" }))).resolves.toMatchObject({ outcome: "confirmed" })
  })
})
