import { afterEach, describe, expect, test } from "bun:test"
import { depositForBurnCall } from "../cctp/deposit-call"
import { cctpRoute, CCTP_MESSENGER_V2 } from "../chains/cctp"
import { MAX_FACTS } from "../describe"
import { erc20Approve } from "../evm/calls"
import { MAX_FEE } from "../evm/send.testing"
import { HARDHAT_ADDRESS_0 } from "../evm/testing.sign"
import { allow, approveArgs, cleanRigs, depositArgs, makeDepositRig, type DepositRig } from "./deposit.testing"

afterEach(cleanRigs)

const ROUTE = cctpRoute("testnet", "base-sepolia")
const MESSENGER = CCTP_MESSENGER_V2.testnet
const USDC_VALUE = `${ROUTE.usdc} declaring the symbol "USDC"`
const MAX_FEE_FACT = { label: "Max fee", value: "200000000000000 wei (0.0002 ETH)" }

const shown = async (rig: DepositRig, args: Record<string, unknown>) => (await rig.approve(args)).description
const targetsOf = (rig: DepositRig, args: Record<string, unknown>) =>
  Promise.resolve().then(() => rig.tool.targets!(rig.tool.input.parse(args), rig.ctx))
const describedOf = (rig: DepositRig, args: Record<string, unknown>) =>
  Promise.resolve().then(() => rig.tool.describe!(rig.tool.input.parse(args), rig.ctx))

describe("what an approval's prompt shows", () => {
  test("the messenger whole with what it is, the USDC with its declared symbol quoted, what is approved and the fee ceiling", async () => {
    expect(await shown(makeDepositRig(), approveArgs({ amount: "10.50" }))).toEqual({
      headline: 'Approve "10.5" USDC on "Base Sepolia" for a Hyperliquid deposit',
      facts: [
        { label: "Spender", value: `${MESSENGER}, the TokenMessengerV2 of Circle's CCTP` },
        { label: "Token", value: USDC_VALUE },
        { label: "Approves", value: "10.5 USDC, for one deposit" },
        MAX_FEE_FACT,
      ],
    })
  })

  test("the messenger is in checksum case and the token is named plainly when it declares no symbol to show", async () => {
    const rig = makeDepositRig()
    rig.fake.usdc.symbol = "revert"
    const facts = (await shown(rig, approveArgs()))?.facts
    expect(facts?.[0]?.value).toStartWith(MESSENGER)
    expect(facts?.[1]).toEqual({ label: "Token", value: ROUTE.usdc })
  })
})

describe("what a deposit's prompt shows", () => {
  test("the account credited and the balance, the token, the amount, Circle's ceiling and the fee ceiling, in that order", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    expect(await shown(rig, depositArgs())).toEqual({
      headline: 'Deposit "10" USDC from "Base Sepolia" to "Hyperliquid testnet"',
      facts: [
        { label: "Credits", value: "this wallet's own Hyperliquid account, its perp balance" },
        { label: "Account", value: HARDHAT_ADDRESS_0 },
        { label: "Token", value: USDC_VALUE },
        { label: "Amount", value: "10 USDC" },
        { label: "Circle fee", value: "at most 0.3 USDC, taken from the amount" },
        MAX_FEE_FACT,
      ],
    })
  })

  test("the spot balance is named as such, and mainnet names its own network and chain", async () => {
    const rig = makeDepositRig({ network: "mainnet", chain: "arbitrum" })
    allow(rig, 10_000_000n, "mainnet")
    const description = await shown(rig, depositArgs({ network: "mainnet", chain: "arbitrum", to: "spot" }))
    expect(description?.headline).toBe('Deposit "10" USDC from "Arbitrum One" to "Hyperliquid"')
    expect(description?.facts[0]).toEqual({
      label: "Credits",
      value: "this wallet's own Hyperliquid account, its spot balance",
    })
  })

  test("an account the network has not seen says what opening it costs, between the token and the amount", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    const labels = (await shown(rig, depositArgs()))?.facts.map((fact) => fact.label)
    expect(labels).toEqual(["Credits", "Account", "Token", "Opens an account", "Amount", "Circle fee", "Max fee"])
    const opens = (await shown(rig, depositArgs()))?.facts[3]
    expect(opens).toEqual({ label: "Opens an account", value: "1 USDC, taken from what arrives" })
    rig.fake.evm.openingFee = 250_000_000n
    expect((await shown(rig, depositArgs()))?.facts[3]?.value).toBe("2.5 USDC, taken from what arrives")
  })

  test("an account whose opening costs nothing shows no opening fact", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    rig.fake.evm.openingFee = 0n
    const labels = (await shown(rig, depositArgs()))?.facts.map((fact) => fact.label)
    expect(labels).toEqual(["Credits", "Account", "Token", "Amount", "Circle fee", "Max fee"])
  })

  test("the account is the sender's own address in checksum case, whatever the wallet's case", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    const account = (await shown(rig, depositArgs()))?.facts[1]
    expect(account).toEqual({ label: "Account", value: HARDHAT_ADDRESS_0 })
    expect(HARDHAT_ADDRESS_0).not.toBe(HARDHAT_ADDRESS_0.toLowerCase())
  })

  test("holds no more facts than a prompt keeps", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    rig.fake.venue.testnet.account(HARDHAT_ADDRESS_0).setRole("missing")
    expect((await shown(rig, depositArgs()))?.facts.length).toBeLessThanOrEqual(MAX_FACTS)
  })
})

describe("what the prompts leave out and what they pin", () => {
  /** Moves what a prompt must not show: Circle's quote, the balances of the wallet and the gas price. */
  function moveTheMarket(rig: DepositRig): void {
    rig.fake.circle.quote("1.7", 260_000)
    rig.fake.usdc.balances.set(HARDHAT_ADDRESS_0.toLowerCase(), 55_000_000n)
    rig.fake.chain.setBalance(HARDHAT_ADDRESS_0, 5n * 10n ** 18n)
    rig.fake.chain.baseFee = 2n * 10n ** 9n
  }

  test("a deposit's prompt and pin do not change while Circle's quote, the balances and the gas price move under the ceilings", async () => {
    const rig = makeDepositRig()
    allow(rig, 10_000_000n)
    const before = await rig.approve(depositArgs())
    moveTheMarket(rig)
    allow(rig, 12_000_000n)
    const after = await rig.approve(depositArgs())
    expect(before.refused).toBeUndefined()
    expect(after.description).toEqual(before.description)
    expect(after.pin).toEqual(before.pin)
    expect(JSON.stringify(before)).not.toMatch(/0\.2\d\d|0\.26|260000|201000|55 USDC|\b100 USDC/)
  })

  test("an approval's prompt and pin do not change either", async () => {
    const rig = makeDepositRig()
    const before = await rig.approve(approveArgs({ amount: "5" }))
    moveTheMarket(rig)
    rig.fake.usdc.balances.set(HARDHAT_ADDRESS_0.toLowerCase(), 9_000_000n)
    const after = await rig.approve(approveArgs({ amount: "5" }))
    expect(before.refused).toBeUndefined()
    expect(after.description).toEqual(before.description)
    expect(after.pin).toEqual(before.pin)
  })

  test("pins what is signed as the EVM tools pin a call: the chain, the sender, the recipient, the value and the data", async () => {
    const rig = makeDepositRig()
    expect((await describedOf(rig, approveArgs())).pins).toEqual({
      chain: "base-sepolia",
      from: HARDHAT_ADDRESS_0,
      to: ROUTE.usdc,
      value: "0",
      data: erc20Approve(MESSENGER, 10_000_000n),
    })
    allow(rig, 10_000_000n)
    expect((await describedOf(rig, depositArgs({ to: "spot" }))).pins).toEqual({
      chain: "base-sepolia",
      from: HARDHAT_ADDRESS_0,
      to: MESSENGER,
      value: "0",
      data: depositForBurnCall({
        network: "testnet",
        usdc: ROUTE.usdc,
        amount: 10_000_000n,
        maxCircleFee: 300_000n,
        account: HARDHAT_ADDRESS_0,
        balance: "spot",
      }),
    })
  })

  test("any change to what is signed changes the pin: the balance, the amount, Circle's ceiling", async () => {
    const rig = makeDepositRig()
    allow(rig, 20_000_000n)
    const pins = new Set<string | undefined>()
    for (const changes of [{}, { to: "spot" }, { amount: "11" }, { max_circle_fee: "301000" }]) {
      pins.add((await rig.approve(depositArgs(changes))).pin)
    }
    expect(pins.size).toBe(4)
    expect(pins.has(undefined)).toBe(false)
    expect((await rig.approve(depositArgs({ max_fee: MAX_FEE }))).pin).toBe((await rig.approve(depositArgs())).pin)
  })
})

describe("the targets", () => {
  test("an approval names the wallet and the spender in the EVM tools' form", async () => {
    expect(await targetsOf(makeDepositRig(), approveArgs())).toEqual([
      `from:${HARDHAT_ADDRESS_0}`,
      `spender:${MESSENGER}`,
    ])
  })

  test("a deposit names the wallet and the Hyperliquid account on its network", async () => {
    const rig = makeDepositRig()
    expect(await targetsOf(rig, depositArgs())).toEqual([
      `from:${HARDHAT_ADDRESS_0}`,
      `to:hyperliquid/testnet/${HARDHAT_ADDRESS_0}`,
    ])
    expect(
      await targetsOf(makeDepositRig({ network: "mainnet" }), depositArgs({ network: "mainnet", chain: "base" })),
    ).toEqual([`from:${HARDHAT_ADDRESS_0}`, `to:hyperliquid/mainnet/${HARDHAT_ADDRESS_0}`])
  })

  test("are named without a read, and none holds a pattern", async () => {
    const rig = makeDepositRig()
    const targets = await targetsOf(rig, depositArgs())
    expect(rig.fake.chain.requests).toHaveLength(0)
    expect(rig.fake.venue.requests).toHaveLength(0)
    expect(targets.some((target) => /[*?]/.test(target))).toBe(false)
  })
})
