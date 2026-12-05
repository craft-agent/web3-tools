import { afterEach, describe, expect, test } from "bun:test"
import { HARDHAT_ADDRESS_0 } from "../evm/testing.sign"
import { allow, cleanRigs, depositArgs, expectRefused, makeDepositRig, type DepositRig } from "./deposit.testing"

afterEach(cleanRigs)

const MAINNET = { network: "mainnet", chain: "base" }

/** The requests the venue's fake received for `network`, as the request type and the address asked about. */
function asked(rig: DepositRig, network: "mainnet" | "testnet"): [string | undefined, unknown][] {
  return rig.fake.venue.requests
    .filter((request) => request.network === network)
    .map((request) => [request.type, (request.body as { user?: string }).user])
}

/** A rig with the allowance and the USDC a deposit of `units` needs. */
function funded(units: bigint, options: Parameters<typeof makeDepositRig>[0] = {}): DepositRig {
  const rig = makeDepositRig(options)
  allow(rig, units, options.network)
  rig.fake.usdc.balances.set(HARDHAT_ADDRESS_0.toLowerCase(), units)
  return rig
}

describe("what testnet adds", () => {
  test("refuses an amount above 1000 USDC before anything is read, and takes 1000", async () => {
    const rig = funded(2_000_000_000n)
    await expectRefused(
      rig,
      depositArgs({ amount: "1000.000001" }),
      "invalid_argument",
      /Circle's testnet forwards at most 1000 USDC in one deposit and fails without a word above it/,
    )
    expect(rig.fake.chain.requests).toHaveLength(0)
    expect((await rig.run(depositArgs({ amount: "1000" }))).outcome).toBe("confirmed")
  })

  test("refuses an account that has none on mainnet, saying why", async () => {
    const rig = funded(10_000_000n)
    rig.fake.venue.mainnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    await expectRefused(
      rig,
      depositArgs(),
      "invalid_argument",
      /has no account on Hyperliquid mainnet, and Circle's testnet forwards a deposit only to an address that has an account on mainnet/,
    )
  })

  test("asks mainnet exactly userRole, about the sender, and nothing else, on every call", async () => {
    const rig = funded(10_000_000n)
    await rig.run(depositArgs())
    const mainnet = asked(rig, "mainnet")
    expect(mainnet.length).toBeGreaterThan(0)
    for (const [type, user] of mainnet) expect([type, user]).toEqual(["userRole", HARDHAT_ADDRESS_0.toLowerCase()])
    expect(new Set(asked(rig, "testnet").map(([type]) => type))).toEqual(new Set(["userRole"]))
    expect(rig.fake.venue.requests.filter((request) => request.path !== "/info")).toEqual([])
  })

  test("is the only rule that reads mainnet: a mainnet deposit asks mainnet's venue alone, and no cap applies", async () => {
    const rig = funded(2_000_000_000n, { network: "mainnet" })
    const result = await rig.run(depositArgs({ ...MAINNET, amount: "1500", max_circle_fee: "400000" }))
    expect(result).toMatchObject({
      network: "mainnet",
      chain: "base",
      outcome: "confirmed",
      arrives_at_least: "1499.6",
    })
    expect(asked(rig, "testnet")).toEqual([])
    expect(asked(rig, "mainnet").length).toBeGreaterThan(0)
    expect(rig.fake.circle.requests.every((request) => request.host === "iris-api.circle.com")).toBe(true)
  })

  test("asks Circle's sandbox on testnet", async () => {
    const rig = funded(10_000_000n)
    await rig.run(depositArgs())
    expect(rig.fake.circle.requests.every((request) => request.host === "iris-api-sandbox.circle.com")).toBe(true)
  })
})

describe("an account the network has not seen", () => {
  test("is opened by the deposit: its fee is read from HyperEVM and the least that arrives is less by it", async () => {
    const rig = funded(10_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    const result = await rig.run(depositArgs())
    expect(result.arrives_at_least).toBe("8.7")
    expect(rig.fake.evm.requests.length).toBeGreaterThan(0)
  })

  test("an account that exists costs nothing to open, and HyperEVM is not read", async () => {
    const rig = funded(10_000_000n)
    const result = await rig.run(depositArgs())
    expect(result.arrives_at_least).toBe("9.7")
    expect(rig.fake.evm.requests).toHaveLength(0)
  })

  test("takes the fee as HyperEVM gives it, rounded up to USDC's smallest unit", async () => {
    const rig = funded(10_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    rig.fake.evm.openingFee = 150_000_001n
    expect((await rig.run(depositArgs())).arrives_at_least).toBe("8.199999")
  })

  test("a deposit that does not exceed Circle's ceiling and the opening fee together is refused, one unit more passes", async () => {
    const rig = funded(2_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    await expectRefused(
      rig,
      depositArgs({ amount: "1.3" }),
      "invalid_argument",
      /has no account on Hyperliquid testnet yet, so the deposit opens it, which takes 1 USDC out of what arrives beside Circle's fee of at most 0.3 USDC, and the amount 1.3 USDC is not more than both/,
    )
    expect((await rig.run(depositArgs({ amount: "1.300001" }))).arrives_at_least).toBe("0.000001")
  })

  test("an opening fee that cannot be read stops the call, naming HyperEVM", async () => {
    const rig = funded(10_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    rig.fake.evm.failure = { error: { code: -32000, message: "down" } }
    const error = (await rig.run(depositArgs()).catch((caught: unknown) => caught)) as Error
    expect(error).toMatchObject({ code: "upstream_error" })
    expect(error.message).toContain("HyperEVM Testnet")
    expect(rig.broadcasts()).toHaveLength(0)
  })

  test("a mainnet account missing on mainnet is opened too, and the testnet rule is not applied to it", async () => {
    const rig = funded(10_000_000n, { network: "mainnet" })
    rig.fake.venue.mainnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    const result = await rig.run(depositArgs(MAINNET))
    expect(result).toMatchObject({ outcome: "confirmed", arrives_at_least: "8.7" })
  })

  test("a testnet account missing on both networks is refused for mainnet's sake, before the opening fee is read", async () => {
    const rig = funded(10_000_000n)
    rig.fake.venue.mainnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    expect((await rig.approve(depositArgs())).refused?.message).toMatch(/no account on Hyperliquid mainnet/)
    expect(rig.fake.evm.requests).toHaveLength(0)
  })
})
