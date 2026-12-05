import { afterEach, describe, expect, test } from "bun:test"
import { MAX_FACTS, wholeCallDescription } from "../describe"
import {
  cleanMoveRigs,
  DEST,
  EVM_RECIPIENT,
  makeMoveRig,
  NEW_DEST,
  PURR_ID,
  SAVINGS,
  sendArgs,
  transferArgs,
  withdrawArgs,
  type MoveRig,
} from "./move.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

const shown = async (rig: MoveRig, args: Record<string, unknown>) => (await rig.approve(args)).description
const targetsOf = (rig: MoveRig, args: Record<string, unknown>) =>
  Promise.resolve().then(() => rig.tool.targets!(rig.tool.input.parse(args), rig.ctx))

describe("what a withdrawal's prompt shows", () => {
  test("the recipient whole, whether it is one of the person's own, the chain, the token, where from, the amount and the fee ceiling", async () => {
    expect(await shown(makeMoveRig(), withdrawArgs({ amount: "10.50" }))).toEqual({
      headline: 'Withdraw "10.5" USDC from "Hyperliquid testnet" to "Base Sepolia"',
      facts: [
        { label: "Recipient", value: EVM_RECIPIENT },
        { label: "Own wallet", value: "not one of your wallets" },
        { label: "Chain", value: "Base Sepolia" },
        { label: "Token", value: "USDC" },
        { label: "From", value: "the perp balance" },
        { label: "Amount", value: "10.5 USDC" },
        { label: "Max fee", value: "at most 0.2 USDC, taken from the amount" },
      ],
    })
  })

  test("the recipient is in checksum case whatever case it was given in, and an own wallet is named", async () => {
    const rig = makeMoveRig()
    const lower = await shown(rig, withdrawArgs({ to: EVM_RECIPIENT.toLowerCase() }))
    expect(lower?.facts[0]).toEqual({ label: "Recipient", value: EVM_RECIPIENT })
    const own = await shown(rig, withdrawArgs({ to: SAVINGS.toLowerCase() }))
    expect(own?.facts.slice(0, 2)).toEqual([
      { label: "Recipient", value: SAVINGS },
      { label: "Own wallet", value: "your wallet savings#0" },
    ])
    expect((await shown(rig, withdrawArgs({ to: OWNER })))?.facts[1]).toEqual({
      label: "Own wallet",
      value: "your wallet main",
    })
  })

  test("mainnet names its own network and chain, and a unified account draws on the spot balance", async () => {
    const rig = makeMoveRig()
    rig.fake.mainnet.account(OWNER).setMode("unifiedAccount")
    const description = await shown(rig, withdrawArgs({ network: "mainnet", chain: "arbitrum" }))
    expect(description?.headline).toBe('Withdraw "10" USDC from "Hyperliquid" to "Arbitrum One"')
    expect(description?.facts[3]).toEqual({ label: "Token", value: "USDC" })
    expect(description?.facts[4]).toEqual({ label: "From", value: "the spot balance" })
  })

  test("the fee as read, the balance and the amount that arrives are in no fact: the prompt is the same when they move", async () => {
    const rig = makeMoveRig()
    const before = await rig.approve(withdrawArgs())
    rig.evm.fee = 190_000n
    rig.fake.testnet.account(OWNER).setPerpState(null, { withdrawable: "60.0" })
    const after = await rig.approve(withdrawArgs())
    expect(after.description).toEqual(before.description)
    expect(after.pin).toEqual(before.pin)
    expect(JSON.stringify(before.description)).not.toMatch(/9\.9|\b100\b/)
  })
})

describe("what a send's prompt shows", () => {
  test("USDC is named plainly, from the perp balance of a standard account", async () => {
    expect(await shown(makeMoveRig(), sendArgs({ amount: "4.50" }))).toEqual({
      headline: 'Send "4.5" "USDC" on "Hyperliquid testnet"',
      facts: [
        { label: "Recipient", value: DEST },
        { label: "Own wallet", value: "not one of your wallets" },
        { label: "Token", value: "USDC" },
        { label: "From", value: "the perp balance" },
        { label: "Amount", value: "4.5 USDC" },
      ],
    })
  })

  test("a token is named by its id with the name it was listed under quoted, and comes from the spot balance", async () => {
    const description = await shown(makeMoveRig(), sendArgs({ token: PURR_ID, amount: "2" }))
    expect(description?.facts).toEqual([
      { label: "Recipient", value: DEST },
      { label: "Own wallet", value: "not one of your wallets" },
      { label: "Token", value: `${PURR_ID} named "PURR"` },
      { label: "From", value: "the spot balance" },
      { label: "Amount", value: "2 PURR" },
    ])
  })

  test("a name another deployer chose for a token is shown as data beside its id, and no name stands for USDC", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.addToken({ name: "USDC", index: 7 })
    rig.fake.testnet.addPair({ base: 7, quote: 0, index: 109 })
    const id = "0x00000000000000000000000000000008"
    rig.fake.testnet.account(OWNER).addBalance("USDC", { total: "5.0", token: 7 })
    const description = await shown(rig, sendArgs({ token: id, amount: "1" }))
    expect(description?.facts[2]).toEqual({ label: "Token", value: `${id} named "USDC"` })
    expect(description?.facts[3]).toEqual({ label: "From", value: "the spot balance" })
  })

  test("a unified account sends everything from the spot balance", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(OWNER).setMode("portfolioMargin")
    expect((await shown(rig, sendArgs()))?.facts[3]).toEqual({ label: "From", value: "the spot balance" })
  })

  test("a destination with no account says what opening it costs and how it is taken, and one with an account says nothing", async () => {
    const rig = makeMoveRig()
    const usdSend = await shown(rig, sendArgs({ to: NEW_DEST }))
    expect(usdSend?.facts.map((fact) => fact.label)).toEqual([
      "Recipient",
      "Own wallet",
      "Token",
      "From",
      "Opens an account",
      "Amount",
    ])
    expect(usdSend?.facts[4]).toEqual({ label: "Opens an account", value: "1 USDC, taken from the amount" })
    const token = await shown(rig, sendArgs({ to: NEW_DEST, token: PURR_ID }))
    expect(token?.facts[4]).toEqual({ label: "Opens an account", value: "1 USDC, taken beside the amount" })
    rig.fake.testnet.account(OWNER).setMode("unifiedAccount")
    const unified = await shown(rig, sendArgs({ to: NEW_DEST }))
    expect(unified?.facts[4]).toEqual({ label: "Opens an account", value: "1 USDC, taken beside the amount" })
    expect((await shown(rig, sendArgs()))?.facts.map((fact) => fact.label)).not.toContain("Opens an account")
  })

  test("a send to one of the person's own wallets says so", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(SAVINGS)
    expect((await shown(rig, sendArgs({ to: SAVINGS })))?.facts[1]).toEqual({
      label: "Own wallet",
      value: "your wallet savings#0",
    })
  })
})

describe("what a transfer's prompt shows", () => {
  test("which way it moves and the amount, and nothing else", async () => {
    const rig = makeMoveRig()
    expect(await shown(rig, transferArgs({ to: "perp", amount: "7.50" }))).toEqual({
      headline: 'Transfer "7.5" USDC on "Hyperliquid testnet"',
      facts: [
        { label: "Moves", value: "from the spot balance to the perp balance" },
        { label: "Amount", value: "7.5 USDC" },
      ],
    })
    expect((await shown(rig, transferArgs({ to: "spot" })))?.facts[0]).toEqual({
      label: "Moves",
      value: "from the perp balance to the spot balance",
    })
  })
})

describe("what every prompt of the tool is", () => {
  test("no more facts than a prompt keeps, none that moves with the market, and pins that hold what is signed", async () => {
    const rig = makeMoveRig()
    const calls = [withdrawArgs(), sendArgs(), sendArgs({ to: NEW_DEST, token: PURR_ID }), transferArgs()]
    for (const args of calls) {
      const description = await wholeCallDescription(rig.tool, args, rig.ctx)
      expect(description?.facts.length).toBeLessThanOrEqual(MAX_FACTS)
    }
    const { pin } = await rig.approve(withdrawArgs())
    const again = await rig.approve(withdrawArgs())
    expect(pin).toEqual(again.pin)
  })

  test("the pins are the network, the sender and the wire of the action without its nonce", async () => {
    const rig = makeMoveRig()
    const description = await wholeCallDescription(rig.tool, sendArgs({ amount: "4" }), rig.ctx)
    expect(description?.pins).toEqual({
      network: "testnet",
      sender: OWNER,
      action: JSON.stringify({
        destination: DEST.toLowerCase(),
        amount: "4",
        time: 0,
        type: "usdSend",
        signatureChainId: "0x66eee",
        hyperliquidChain: "Testnet",
      }),
    })
    const other = await wholeCallDescription(rig.tool, sendArgs({ amount: "5" }), rig.ctx)
    expect(other?.pins?.action).not.toBe(description?.pins?.action)
    const mainnet = await wholeCallDescription(rig.tool, sendArgs({ network: "mainnet", amount: "4" }), rig.ctx)
    expect(mainnet?.pins?.network).toBe("mainnet")
    expect(mainnet?.pins?.action).toContain('"hyperliquidChain":"Mainnet"')
  })

  test("a mode that changes changes the pin, and so does a destination, an amount and a chain", async () => {
    const rig = makeMoveRig()
    const pinOf = async (args: Record<string, unknown>) => (await rig.approve(args)).pin
    const base = await pinOf(withdrawArgs())
    expect(await pinOf(withdrawArgs({ chain: "sepolia" }))).not.toEqual(base)
    expect(await pinOf(withdrawArgs({ to: SAVINGS }))).not.toEqual(base)
    expect(await pinOf(withdrawArgs({ amount: "11" }))).not.toEqual(base)
    rig.fake.testnet.account(OWNER).setMode("unifiedAccount")
    expect(await pinOf(withdrawArgs())).not.toEqual(base)
  })
})

describe("what a move names as its targets", () => {
  test("a withdrawal names the wallet on its network and the recipient on its chain", async () => {
    const rig = makeMoveRig()
    expect(await targetsOf(rig, withdrawArgs())).toEqual([
      `account:testnet/${OWNER}`,
      `to:base-sepolia/${EVM_RECIPIENT}`,
    ])
    expect(
      await targetsOf(
        rig,
        withdrawArgs({ account: "savings", network: "mainnet", chain: "base", to: OWNER.toLowerCase() }),
      ),
    ).toEqual([`account:mainnet/${SAVINGS}`, `to:base/${OWNER}`])
  })

  test("a send names the destination on the network, and a transfer the wallet alone", async () => {
    const rig = makeMoveRig()
    expect(await targetsOf(rig, sendArgs())).toEqual([`account:testnet/${OWNER}`, `to:testnet/${DEST}`])
    expect(await targetsOf(rig, transferArgs())).toEqual([`account:testnet/${OWNER}`])
  })

  test("targets read nothing from the venue or from HyperEVM, and refuse what the arguments cannot mean", async () => {
    const rig = makeMoveRig()
    await targetsOf(rig, withdrawArgs())
    await targetsOf(rig, sendArgs())
    expect(rig.fake.requests).toEqual([])
    expect(rig.evm.requests).toEqual([])
    await expect(targetsOf(rig, withdrawArgs({ chain: "base" }))).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(targetsOf(rig, sendArgs({ to: "vitalik.eth" }))).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(targetsOf(rig, sendArgs({ chain: "base" }))).rejects.toMatchObject({ code: "invalid_argument" })
  })
})
