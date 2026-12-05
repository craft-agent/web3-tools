import { afterEach, describe, expect, test } from "bun:test"
import { HYPEREVM } from "../chains/hyperevm"
import { WITHDRAWAL_FEE_SELECTOR } from "../cctp/withdrawal-fee"
import {
  cleanMoveRigs,
  DEST,
  EVM_RECIPIENT,
  makeMoveRig,
  NEW_DEST,
  perpOf,
  postedMove,
  PURR,
  PURR_ID,
  sendArgs,
  spotOf,
  transferArgs,
  USDC,
  withdrawArgs,
} from "./move.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanMoveRigs)

const CHAIN = { signatureChainId: "0x66eee", hyperliquidChain: "Testnet" }

describe("what a withdrawal signs", () => {
  test("a standard account's is one sendToEvmWithData from the perp balance, to the chain's CCTP domain, with its keys in the venue's order", async () => {
    const rig = makeMoveRig()
    await rig.invoke(withdrawArgs({ amount: "10.50", chain: "base-sepolia" }))
    const action = postedMove(rig)
    expect(action).toEqual({
      type: "sendToEvmWithData",
      token: "USDC",
      amount: "10.5",
      sourceDex: "",
      destinationRecipient: EVM_RECIPIENT.toLowerCase(),
      addressEncoding: "hex",
      destinationChainId: 6,
      gasLimit: 200000,
      data: "0x",
      nonce: expect.any(Number),
      ...CHAIN,
    })
    expect(Object.keys(action)).toEqual([
      "type",
      "token",
      "amount",
      "sourceDex",
      "destinationRecipient",
      "addressEncoding",
      "destinationChainId",
      "gasLimit",
      "data",
      "nonce",
      "signatureChainId",
      "hyperliquidChain",
    ])
  })

  test("a unified account's draws on the spot balance", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(OWNER).setMode("unifiedAccount")
    await rig.invoke(withdrawArgs({ chain: "arbitrum-sepolia" }))
    expect(postedMove(rig)).toMatchObject({ sourceDex: "spot", destinationChainId: 3 })
    expect(spotOf(rig, 0)).toBe("40")
    expect(perpOf(rig)).toBe("100.0")
  })

  test("mainnet signs for Mainnet and the mainnet chain's domain, and asks mainnet's HyperEVM for the fee", async () => {
    const rig = makeMoveRig()
    await rig.invoke(withdrawArgs({ network: "mainnet", chain: "polygon" }))
    expect(postedMove(rig)).toMatchObject({ hyperliquidChain: "Mainnet", destinationChainId: 7 })
    expect(new Set(rig.evm.requests.map((request) => request.url))).toEqual(new Set([HYPEREVM.mainnet.rpc]))
  })

  test("reads the fee of the destination's domain from the CoreDepositWallet with shouldForward true: when the call is gated, built and built again under the lock", async () => {
    const rig = makeMoveRig()
    rig.evm.setFee(2, 150_000n)
    const result = await rig.invoke(withdrawArgs({ chain: "optimism-sepolia" }))
    const call = {
      to: HYPEREVM.testnet.coreDepositWallet,
      data: `0x${WITHDRAWAL_FEE_SELECTOR}${"0".repeat(63)}1${"0".repeat(63)}2`,
    }
    expect(rig.evm.requests.map((request) => request.params)).toEqual([
      [call, "latest"],
      [call, "latest"],
      [call, "latest"],
    ])
    expect(result.arrives).toBe("9.85")
  })

  test("returns what the venue did, the amount that arrives and no note, and the venue's balance and withdrawal show it", async () => {
    const rig = makeMoveRig()
    const result = await rig.invoke(withdrawArgs())
    expect(result).toMatchObject({
      network: "testnet",
      account: OWNER,
      kind: "withdraw",
      outcome: "confirmed",
      arrives: "9.9",
      note: null,
    })
    expect(perpOf(rig)).toBe("90")
    expect(rig.fake.testnet.exchange.withdrawals()).toMatchObject([
      { signer: OWNER.toLowerCase(), amount: "10", source: "perp", domain: 6, recipient: EVM_RECIPIENT.toLowerCase() },
    ])
    const [row] = await rig.rows()
    expect(row).toMatchObject({
      id: result.ledger_row,
      hash: result.hash,
      outcome: "confirmed",
      nonce: expect.any(String),
    })
  })

  test("the ledger row names the recipient, USDC and the amount in the token's smallest unit", async () => {
    const rig = makeMoveRig()
    rig.evm.fee = 0n
    await rig.invoke(withdrawArgs({ amount: "0.000001" }))
    expect(await rig.rows()).toMatchObject([
      {
        family: "hyperliquid",
        chain: "testnet",
        sender: OWNER,
        kind: "withdraw",
        recipient: EVM_RECIPIENT,
        token: "USDC",
        amount: "100",
      },
    ])
  })
})

describe("what a send signs", () => {
  test("USDC from a standard account is one usdSend from the perp balance", async () => {
    const rig = makeMoveRig()
    const result = await rig.invoke(sendArgs({ amount: "4.0" }))
    const action = postedMove(rig)
    expect(action).toEqual({
      type: "usdSend",
      destination: DEST.toLowerCase(),
      amount: "4",
      time: expect.any(Number),
      ...CHAIN,
    } as never)
    expect(Object.keys(action)).toEqual([
      "destination",
      "amount",
      "time",
      "type",
      "signatureChainId",
      "hyperliquidChain",
    ])
    expect(result).toMatchObject({ kind: "send", outcome: "confirmed", arrives: null, note: null })
    expect([perpOf(rig), perpOf(rig, DEST)]).toEqual(["96", "9"])
  })

  test("a token from a standard account is one spotSend of NAME:id from the spot balance", async () => {
    const rig = makeMoveRig()
    await rig.invoke(sendArgs({ token: PURR_ID, amount: "2.5" }))
    expect(postedMove(rig)).toMatchObject({
      type: "spotSend",
      destination: DEST.toLowerCase(),
      token: PURR,
      amount: "2.5",
    })
    expect([spotOf(rig, 1), spotOf(rig, 1, DEST)]).toEqual(["7.5", "2.5"])
  })

  test("a unified account's USDC is a sendAsset from the spot balance to the destination's perp balance, a token's to its spot balance", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.account(OWNER).setMode("portfolioMargin")
    await rig.invoke(sendArgs({ amount: "4" }))
    await rig.invoke(sendArgs({ token: PURR_ID, amount: "2" }))
    const base = { type: "sendAsset", destination: DEST.toLowerCase(), sourceDex: "spot", fromSubAccount: "" }
    expect(postedMove(rig)).toMatchObject({ ...base, destinationDex: "", token: USDC, amount: "4" })
    expect(postedMove(rig, 1)).toMatchObject({ ...base, destinationDex: "spot", token: PURR, amount: "2" })
    expect(Object.keys(postedMove(rig))).toEqual([
      "type",
      "destination",
      "sourceDex",
      "destinationDex",
      "token",
      "amount",
      "fromSubAccount",
      "nonce",
      "signatureChainId",
      "hyperliquidChain",
    ])
    expect([spotOf(rig, 0), perpOf(rig, DEST), spotOf(rig, 1, DEST)]).toEqual(["46", "9", "2"])
  })

  test("a destination with no account is opened: 1 USDC comes out of a usdSend's amount, and goes beside any other send's", async () => {
    const rig = makeMoveRig()
    await rig.invoke(sendArgs({ to: NEW_DEST, amount: "5" }))
    expect(perpOf(rig, NEW_DEST)).toBe("4")
    expect(perpOf(rig)).toBe("95")
    const another = "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65"
    await rig.invoke(sendArgs({ to: another, token: PURR_ID, amount: "1" }))
    expect(spotOf(rig, 0)).toBe("49")
    expect([spotOf(rig, 1), spotOf(rig, 1, another)]).toEqual(["9", "1"])
  })

  test("the ledger row records the recipient, USDC or the token's id, and the amount in the token's smallest unit", async () => {
    const rig = makeMoveRig()
    await rig.invoke(sendArgs({ amount: "4" }))
    await rig.invoke(sendArgs({ token: PURR_ID, amount: "2.5" }))
    expect(await rig.rows()).toMatchObject([
      { kind: "send", recipient: DEST, token: "USDC", amount: "400000000" },
      { kind: "send", recipient: DEST, token: PURR_ID, amount: "250000000" },
    ])
  })

  test("a token the venue lists with more decimals than 8 is signed with at most 8 and recorded in its own unit", async () => {
    const rig = makeMoveRig()
    rig.fake.testnet.addToken({ name: "WIDE", index: 5, weiDecimals: 18 })
    rig.fake.testnet.addPair({ base: "WIDE", quote: "USDC", index: 108 })
    rig.fake.testnet.account(OWNER).addBalance("WIDE", { total: "3.0" })
    const id = "0x00000000000000000000000000000006"
    await rig.invoke(sendArgs({ token: id, amount: "0.12345678" }))
    expect(postedMove(rig)).toMatchObject({ amount: "0.12345678" })
    expect(await rig.rows()).toMatchObject([{ token: id, amount: "123456780000000000" }])
  })
})

describe("what a transfer signs", () => {
  test("to the perp balance is one usdClassTransfer with toPerp true, and to the spot balance with it false", async () => {
    const rig = makeMoveRig()
    await rig.invoke(transferArgs({ to: "perp", amount: "20" }))
    await rig.invoke(transferArgs({ to: "spot", amount: "5.5" }))
    expect(postedMove(rig)).toMatchObject({ type: "usdClassTransfer", amount: "20", toPerp: true, ...CHAIN })
    expect(postedMove(rig, 1)).toMatchObject({ type: "usdClassTransfer", amount: "5.5", toPerp: false })
    expect(Object.keys(postedMove(rig))).toEqual([
      "type",
      "amount",
      "toPerp",
      "nonce",
      "signatureChainId",
      "hyperliquidChain",
    ])
    expect([spotOf(rig, 0), perpOf(rig)]).toEqual(["35.5", "114.5"])
  })

  test("the ledger row is the account itself, USDC and the amount in its smallest unit", async () => {
    const rig = makeMoveRig()
    await rig.invoke(transferArgs({ to: "perp", amount: "20" }))
    expect(await rig.rows()).toMatchObject([
      { kind: "transfer", recipient: OWNER, token: "USDC", amount: "2000000000", outcome: "confirmed" },
    ])
  })

  test("a transfer sent by the seed-phrase wallet signs as its own account", async () => {
    const rig = makeMoveRig()
    const SAVINGS = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94"
    rig.fake.testnet.account(SAVINGS).addBalance("USDC", { total: "9.0" })
    const result = await rig.invoke(transferArgs({ account: "savings", to: "perp", amount: "4" }))
    expect(result.account).toBe(SAVINGS)
    expect(spotOf(rig, 0, SAVINGS)).toBe("5")
  })
})
