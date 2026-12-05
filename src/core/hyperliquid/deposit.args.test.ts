import { afterEach, describe, expect, test } from "bun:test"
import { cctpRoutes } from "../chains/cctp"
import { allow, approveArgs, cleanRigs, depositArgs, expectRefused, makeDepositRig } from "./deposit.testing"

afterEach(cleanRigs)

const TESTNET_CHAINS = cctpRoutes("testnet").map((route) => route.key)
const MAINNET_CHAINS = cctpRoutes("mainnet").map((route) => route.key)

describe("the arguments of an approval", () => {
  test("take the amount and the gas ceiling, and refuse the fields of a deposit", async () => {
    for (const extra of [{ to: "perp" }, { max_circle_fee: "300000" }, { to: "spot", max_circle_fee: "0" }]) {
      await expectRefused(
        makeDepositRig(),
        approveArgs(extra),
        "invalid_argument",
        /`to` and `max_circle_fee` are for a `deposit`/,
      )
    }
  })
})

describe("the arguments of a deposit", () => {
  test("need the balance and Circle's ceiling, and refuse a call without either", async () => {
    for (const missing of ["to", "max_circle_fee"]) {
      const rig = makeDepositRig()
      allow(rig, 10_000_000n)
      await expectRefused(
        rig,
        depositArgs({ [missing]: undefined }),
        "invalid_argument",
        /needs `to` .* and `max_circle_fee`/,
      )
    }
  })

  test("take the balance as perp or spot only", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    const parsed = rig.tool.input.safeParse(depositArgs({ to: "savings" }))
    expect(parsed.success).toBe(false)
    expect(rig.tool.input.safeParse(depositArgs({ to: "spot" })).success).toBe(true)
  })

  test("take Circle's ceiling as digits, in USDC's smallest unit", async () => {
    for (const bad of ["0.3", "-1", "3e5", " 300000", "0300000"]) {
      const rig = makeDepositRig()
      allow(rig, 10_000_000n)
      await expectRefused(
        rig,
        depositArgs({ max_circle_fee: bad }),
        "invalid_argument",
        /max_circle_fee must be a whole number/,
      )
    }
  })
})

describe("the arguments both kinds take", () => {
  test("the amount is a decimal above 0 with at most 6 decimals, never rounded", async () => {
    const cases: [string, RegExp][] = [
      ["0", /must be more than 0/],
      ["0.0000001", /more decimal places than the token: it has 6 decimals/],
      ["1.2345678", /more decimal places/],
      ["0.000000", /must be more than 0/],
    ]
    for (const [amount, message] of cases) {
      await expectRefused(makeDepositRig(), approveArgs({ amount }), "invalid_argument", message)
    }
    for (const amount of ["", "-1", "1e3", ".5", "1.", "007", "ten"]) {
      expect(makeDepositRig().tool.input.safeParse(approveArgs({ amount })).success, amount).toBe(false)
    }
  })

  test("max_fee is digits in wei, as the EVM tools take it", async () => {
    for (const bad of ["0.1", "-5", "1e15", "0200"]) {
      await expectRefused(
        makeDepositRig(),
        approveArgs({ max_fee: bad }),
        "invalid_argument",
        /max_fee must be a whole number/,
      )
    }
  })

  test("the chain must pair with the network, and a refusal lists the chains that do, before the chain is read", async () => {
    const rig = makeDepositRig()
    const cases: [Record<string, unknown>, string[]][] = [
      [{ chain: "base" }, TESTNET_CHAINS],
      [{ chain: "bnb" }, TESTNET_CHAINS],
      [{ network: "mainnet" }, MAINNET_CHAINS],
    ]
    for (const [changes, listed] of cases) {
      const refused = (await rig.approve(approveArgs(changes))).refused
      expect(refused?.code).toBe("invalid_argument")
      expect(refused?.message).toContain(listed.join(", "))
    }
    expect(rig.fake.chain.requests).toHaveLength(0)
    expect(rig.fake.venue.requests).toHaveLength(0)
    expect(rig.fake.circle.requests).toHaveLength(0)
  })

  test("an argument the tool does not take is refused as invalid_argument by the tool", async () => {
    const rig = makeDepositRig()
    await expect(rig.invoke(approveArgs({ recipient: "0x1" }))).rejects.toMatchObject({ code: "invalid_argument" })
  })

  test("a sender with no key is refused before anything is read", async () => {
    const rig = makeDepositRig()
    const approval = await rig.approve(approveArgs({ account: "ghost" }))
    expect(approval.refused).toBeDefined()
    expect(rig.fake.chain.requests).toHaveLength(0)
    expect(rig.fake.venue.requests).toHaveLength(0)
    expect(rig.fake.evm.requests).toHaveLength(0)
    expect(rig.fake.circle.requests).toHaveLength(0)
  })
})
