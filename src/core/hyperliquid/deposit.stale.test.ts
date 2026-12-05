import { afterEach, describe, expect, test } from "bun:test"
import { HARDHAT_ADDRESS_0 } from "../evm/testing.sign"
import { allow, cleanRigs, depositArgs, makeDepositRig, onAllowanceRead, type DepositRig } from "./deposit.testing"

afterEach(cleanRigs)

/** A rig that is told to change the world at the allowance's second read, which is the run's check under the ledger's lock. */
function changingUnderTheLock(change: (rig: DepositRig) => void): DepositRig {
  const rig = makeDepositRig()
  allow(rig, 10_000_000n)
  onAllowanceRead(rig, 2, () => change(rig))
  return rig
}

/** The call fails as stale when it runs, with nothing signed, sent or recorded. */
async function expectStale(rig: DepositRig): Promise<void> {
  const error = await rig.tool.execute(rig.tool.input.parse(depositArgs()), rig.ctx).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code: "stale" })
  expect((error as Error).message).toContain("What the call was checked against changed")
  expect((error as Error).message).toContain("Nothing was sent.")
  expect(rig.broadcasts()).toHaveLength(0)
  expect(await rig.rows()).toEqual([])
}

describe("a deposit whose checks no longer pass under the ledger's lock", () => {
  test("is stale when Circle's quote rises above max_circle_fee between the prompt and the run", async () => {
    const rig = changingUnderTheLock((changed) => changed.fake.circle.quote("1", 350_000))
    await expectStale(rig)
    expect(rig.fake.circle.requests).toHaveLength(2)
  })

  test("is stale when the allowance is spent meanwhile", async () => {
    await expectStale(changingUnderTheLock((changed) => allow(changed, 0n)))
    await expectStale(changingUnderTheLock((changed) => allow(changed, 9_999_999n)))
  })

  test("is stale when the wallet's USDC falls short meanwhile", async () => {
    await expectStale(
      changingUnderTheLock((changed) => changed.fake.usdc.balances.set(HARDHAT_ADDRESS_0.toLowerCase(), 9_999_999n)),
    )
  })

  test("is stale when the wallet can no longer pay max_fee meanwhile", async () => {
    await expectStale(changingUnderTheLock((changed) => changed.fake.chain.setBalance(HARDHAT_ADDRESS_0, 10n ** 14n)))
  })

  test("is stale when the account has lost its place on mainnet meanwhile, on testnet", async () => {
    await expectStale(
      changingUnderTheLock((changed) => changed.fake.venue.mainnet.account(HARDHAT_ADDRESS_0).setRole("missing")),
    )
  })

  test("is stale when opening the account comes to cost more than the deposit can bear meanwhile", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    onAllowanceRead(rig, 2, () => (rig.fake.evm.openingFee = 1_000_000_000n))
    await expectStale(rig)
    expect(rig.fake.evm.requests).toHaveLength(2)
  })

  test("a read that fails under the lock stays what it is, upstream_error, and sends nothing", async () => {
    const rig = changingUnderTheLock((changed) => (changed.fake.circle.failure = { status: 500 }))
    const error = await rig.tool
      .execute(rig.tool.input.parse(depositArgs()), rig.ctx)
      .catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: "upstream_error" })
    expect(rig.broadcasts()).toHaveLength(0)
    expect(await rig.rows()).toEqual([])
  })

  test("a quote that rose but stays under max_circle_fee changes nothing: the call runs", async () => {
    const rig = changingUnderTheLock((changed) => changed.fake.circle.quote("1.9", 280_000))
    expect((await rig.tool.execute(rig.tool.input.parse(depositArgs()), rig.ctx)).outcome).toBe("confirmed")
  })
})

describe("a deposit refused after its prompt", () => {
  test("a quote that rose above max_circle_fee before the run is refused by the gate, and nothing is sent", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    const approval = await rig.approve(depositArgs())
    expect(approval.refused).toBeUndefined()
    rig.fake.circle.quote("1", 350_000)
    await expect(rig.run(depositArgs())).rejects.toMatchObject({ code: "invalid_argument" })
    expect(rig.broadcasts()).toHaveLength(0)
  })

  test("the call changed since its prompt: the pin fails the run as stale, with nothing sent", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    const { pin } = await rig.approve(depositArgs())
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("user")
    const { checkPin } = await import("../../entry/pin")
    await expect(checkPin(rig.tool, depositArgs(), rig.ctx, pin)).rejects.toMatchObject({ code: "stale" })
    expect(rig.broadcasts()).toHaveLength(0)
  })
})
