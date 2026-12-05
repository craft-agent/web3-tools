import { afterEach, describe, expect, test } from "bun:test"
import { depositForBurnCall } from "../cctp/deposit-call"
import { CCTP_MESSENGER_V2, cctpRoute } from "../chains/cctp"
import { HARDHAT_ADDRESS_0 } from "../evm/testing.sign"
import { allow, approveArgs, cleanRigs, depositArgs, expectRefused, makeDepositRig, USDC_HELD } from "./deposit.testing"

afterEach(cleanRigs)

const ROUTE = cctpRoute("testnet", "base-sepolia")

/** What the fake Circle quotes for 10 USDC: 1 basis point and 0.2 USDC to forward. */
const QUOTE = 201_000n

describe("a deposit and the allowance", () => {
  test("is refused while the allowance is short, naming the approval of the same amount", async () => {
    for (const held of [0n, 9_999_999n]) {
      const rig = makeDepositRig()
      allow(rig, held)
      await expectRefused(
        rig,
        depositArgs(),
        "invalid_argument",
        /allows Circle's CCTP TokenMessengerV2 .* to spend less than 10 USDC.*Run kind approve for the same amount, 10 USDC, first/,
      )
    }
  })

  test("runs once an approval of the amount has landed in the chain, and burns for HyperEVM's forwarder with the hook", async () => {
    const rig = makeDepositRig()
    expect((await rig.run(approveArgs())).outcome).toBe("confirmed")

    const result = await rig.run(depositArgs({ to: "spot" }))

    const rows = await rig.rows()
    const tx = rig.fake.chain.receiptOf(rows[1]!.hash)!.tx
    expect(tx.to.toLowerCase()).toBe(CCTP_MESSENGER_V2.testnet.toLowerCase())
    expect(tx.value).toBe(0n)
    expect(tx.data).toBe(
      depositForBurnCall({
        network: "testnet",
        usdc: ROUTE.usdc,
        amount: 10_000_000n,
        maxCircleFee: 300_000n,
        account: HARDHAT_ADDRESS_0,
        balance: "spot",
      }),
    )
    expect(result).toMatchObject({ kind: "deposit", outcome: "confirmed", credits: "spot", from: HARDHAT_ADDRESS_0 })
    expect(rows.map((row) => [row.kind, row.nonce])).toEqual([
      ["approve", "0"],
      ["deposit", "1"],
    ])
  })

  test("an allowance of more than the amount is enough, and one for another spender is not", async () => {
    const rig = makeDepositRig()
    allow(rig, 50_000_000n)
    expect((await rig.run(depositArgs())).outcome).toBe("confirmed")
    const other = makeDepositRig()
    other.fake.usdc.allowances.set(`${HARDHAT_ADDRESS_0.toLowerCase()}:${HARDHAT_ADDRESS_0.toLowerCase()}`, 50_000_000n)
    await expectRefused(other, depositArgs(), "invalid_argument", /to spend less than 10 USDC/)
  })
})

describe("what a deposit refuses besides", () => {
  test("a wallet that holds less USDC than the amount", async () => {
    const rig = makeDepositRig()
    allow(rig, 200_000_000n)
    expect(USDC_HELD).toBe(100_000_000n)
    await expectRefused(
      rig,
      depositArgs({ amount: "100.000001", max_circle_fee: "300000" }),
      "invalid_argument",
      /holds 100 USDC on Base Sepolia, less than the 100.000001 USDC to deposit/,
    )
  })

  test("a max_circle_fee below Circle's quote, naming both in USDC; the quote itself passes", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    await expectRefused(
      rig,
      depositArgs({ max_circle_fee: String(QUOTE - 1n) }),
      "invalid_argument",
      /Circle's fee for a fast transfer of 10 USDC from Base Sepolia to Hyperliquid testnet is 0.201 USDC \(201000 in USDC's smallest unit\), more than max_circle_fee, 0.200999 USDC \(200999\)\. Raise max_circle_fee/,
    )
    expect((await rig.run(depositArgs({ max_circle_fee: String(QUOTE) }))).outcome).toBe("confirmed")
  })

  test("an amount that does not exceed max_circle_fee, before anything is read", async () => {
    const rig = makeDepositRig()
    await expectRefused(
      rig,
      depositArgs({ amount: "0.3", max_circle_fee: "300000" }),
      "invalid_argument",
      /amount 0.3 USDC is not more than max_circle_fee, 0.3 USDC.*nothing could arrive/,
    )
    await expectRefused(
      rig,
      depositArgs({ amount: "0.2", max_circle_fee: "300000" }),
      "invalid_argument",
      /not more than/,
    )
    expect(rig.fake.chain.requests).toHaveLength(0)
    expect(rig.fake.circle.requests).toHaveLength(0)
    allow(rig, 1_000_000n)
    expect((await rig.run(depositArgs({ amount: "0.300001", max_circle_fee: "300000" }))).outcome).toBe("confirmed")
  })

  test("a quote that cannot be read stops the call, naming Circle and no address", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    rig.fake.circle.failure = { status: 500 }
    const approval = await rig.approve(depositArgs())
    expect(approval.refused).toMatchObject({ code: "upstream_error" })
    expect(approval.refused?.message).toContain("Circle")
    expect(approval.refused?.message).not.toMatch(/https?:|circle\.com/i)
    await expect(rig.run(depositArgs())).rejects.toMatchObject({ code: "upstream_error" })
    rig.fake.circle.failure = undefined
    rig.fake.circle.rows = []
    await expect(rig.run(depositArgs())).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.broadcasts()).toHaveLength(0)
    expect(await rig.rows()).toEqual([])
  })

  test("a wallet that cannot cover max_fee, and a transaction the chain would revert", async () => {
    const poor = makeDepositRig()
    allow(poor, 10_000_000n)
    poor.fake.chain.setBalance(HARDHAT_ADDRESS_0, 10n ** 14n)
    await expectRefused(poor, depositArgs(), "invalid_argument", /holds 100000000000000 wei.*Give a smaller max_fee/)
    const reverting = makeDepositRig()
    allow(reverting, 10_000_000n)
    reverting.fake.chain.estimateRevert = "execution reverted"
    await expectRefused(reverting, depositArgs(), "invalid_argument", /chain would revert this transaction/)
  })

  test("the refusals come in an order: the arguments, the allowance, the balance, Circle's quote", async () => {
    const rig = makeDepositRig()
    const all = depositArgs({ amount: "200", max_circle_fee: "1" })
    expect((await rig.approve(all)).refused?.message).toMatch(/to spend less than 200 USDC/)
    allow(rig, 200_000_000n)
    expect((await rig.approve(all)).refused?.message).toMatch(/holds 100 USDC .* less than the 200 USDC to deposit/)
    rig.fake.usdc.balances.set(HARDHAT_ADDRESS_0.toLowerCase(), 300_000_000n)
    expect((await rig.approve(all)).refused?.message).toMatch(/Circle's fee for a fast transfer of 200 USDC/)
  })
})
