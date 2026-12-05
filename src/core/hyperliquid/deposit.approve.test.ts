import { afterEach, describe, expect, test } from "bun:test"
import { cctpRoute, CCTP_MESSENGER_V2 } from "../chains/cctp"
import { addressWord, word } from "../evm/abi"
import { HARDHAT_ADDRESS_0 } from "../evm/testing.sign"
import {
  allow,
  allowanceKey,
  approveArgs,
  cleanRigs,
  expectRefused,
  makeDepositRig,
  onAllowanceRead,
  USDC_HELD,
} from "./deposit.testing"

afterEach(cleanRigs)

const ROUTE = cctpRoute("testnet", "base-sepolia")
const MESSENGER = CCTP_MESSENGER_V2.testnet
const APPROVE = "0x095ea7b3"

describe("an approval", () => {
  test("is one transaction to the chain's USDC: approve(the network's messenger, exactly the amount)", async () => {
    const rig = makeDepositRig()
    const result = await rig.run(approveArgs({ amount: "12.345678" }))

    const [row] = await rig.rows()
    const tx = rig.fake.chain.receiptOf(row!.hash)!.tx
    expect(tx.to.toLowerCase()).toBe(ROUTE.usdc.toLowerCase())
    expect(tx.value).toBe(0n)
    expect(tx.data).toBe(`${APPROVE}${addressWord(MESSENGER)}${word(12_345_678n)}`)
    expect(rig.fake.usdc.allowances.get(allowanceKey("testnet"))).toBe(12_345_678n)
    expect(rig.broadcasts()).toHaveLength(1)
    expect(result).toEqual({
      network: "testnet",
      chain: "base-sepolia",
      kind: "approve",
      from: HARDHAT_ADDRESS_0,
      hash: row!.hash,
      outcome: "confirmed",
      ledger_row: row!.id,
      block: "101",
      explorer: `https://sepolia.basescan.org/tx/${row!.hash}`,
      amount: "12.345678",
      credits: null,
      arrives_at_least: null,
      note: null,
    })
  })

  test("records an EVM row of kind approve for the spender, the USDC and the amount in its smallest unit", async () => {
    const rig = makeDepositRig()
    await rig.run(approveArgs())
    expect(await rig.rows()).toMatchObject([
      {
        family: "evm",
        chain: "base-sepolia",
        kind: "approve",
        sender: HARDHAT_ADDRESS_0,
        recipient: MESSENGER,
        token: ROUTE.usdc,
        amount: "10000000",
        nonce: "0",
        outcome: "confirmed",
      },
    ])
  })

  test("takes the spender from the table of the network, so mainnet's chain asks for mainnet's messenger", async () => {
    const rig = makeDepositRig({ network: "mainnet" })
    await rig.run(approveArgs({ network: "mainnet", chain: "base" }))
    const tx = rig.fake.chain.receiptOf((await rig.rows())[0]!.hash)!.tx
    expect(tx.data).toBe(`${APPROVE}${addressWord(CCTP_MESSENGER_V2.mainnet)}${word(10_000_000n)}`)
    expect(tx.to.toLowerCase()).toBe(cctpRoute("mainnet", "base").usdc.toLowerCase())
  })

  test("reads nothing of Circle, HyperEVM or the venue", async () => {
    const rig = makeDepositRig()
    await rig.run(approveArgs())
    expect(rig.fake.circle.requests).toHaveLength(0)
    expect(rig.fake.evm.requests).toHaveLength(0)
    expect(rig.fake.venue.requests).toHaveLength(0)
  })
})

describe("what an approval refuses", () => {
  test("an allowance that already covers the amount, saying the deposit can run", async () => {
    for (const held of [10_000_000n, 99_000_000n]) {
      const rig = makeDepositRig()
      allow(rig, held)
      await expectRefused(
        rig,
        approveArgs(),
        "invalid_argument",
        new RegExp(
          `already allows Circle's CCTP TokenMessengerV2 \\(${MESSENGER}\\) to spend at least 10 USDC.*the deposit of 10 USDC can run`,
        ),
      )
    }
  })

  test("an allowance below the amount is no reason to refuse: the approval replaces it", async () => {
    const rig = makeDepositRig()
    allow(rig, 9_999_999n)
    expect((await rig.run(approveArgs())).outcome).toBe("confirmed")
    expect(rig.fake.usdc.allowances.get(allowanceKey("testnet"))).toBe(10_000_000n)
  })

  test("a wallet that holds less USDC than the amount", async () => {
    await expectRefused(
      makeDepositRig(),
      approveArgs({ amount: "100.000001" }),
      "invalid_argument",
      /holds 100 USDC on Base Sepolia, less than the 100.000001 USDC to approve/,
    )
    const rig = makeDepositRig()
    rig.fake.usdc.balances.set(HARDHAT_ADDRESS_0.toLowerCase(), USDC_HELD - 1n)
    expect((await rig.approve(approveArgs({ amount: "100" }))).refused?.code).toBe("invalid_argument")
  })

  test("a wallet that cannot cover max_fee in the chain's coin, and a max_fee below what the network asks", async () => {
    const rig = makeDepositRig()
    rig.fake.chain.setBalance(HARDHAT_ADDRESS_0, 10n ** 14n)
    await expectRefused(rig, approveArgs(), "invalid_argument", /holds 100000000000000 wei.*Give a smaller max_fee/)
    await expectRefused(
      makeDepositRig(),
      approveArgs({ max_fee: "1000" }),
      "invalid_argument",
      /max_fee 1000 wei is below the/,
    )
  })

  test("a read that fails stops the call: it is never taken for an allowance of 0 or a balance of 0", async () => {
    const rig = makeDepositRig()
    onAllowanceRead(rig, 1, () =>
      rig.fake.chain.inject("eth_call", { error: { code: -32000, message: "internal error" } }),
    )
    await expect(rig.run(approveArgs())).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.broadcasts()).toHaveLength(0)
    expect(await rig.rows()).toEqual([])
  })
})
