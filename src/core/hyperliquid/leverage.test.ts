import { afterEach, describe, expect, test } from "bun:test"
import { holdsKeyMaterial } from "../signer/testing"
import { isoTimeMs } from "../time"
import { cleanLeverageRigs, leverageArgs, makeLeverageRig, marginArgs, marginOf } from "./leverage.testing"
import { LEVERAGE_ABOVE_MAXIMUM, MARGIN_TOO_LOW } from "./testing.exchange.leverage"
import { ACTION_VALIDITY_MS } from "./write.driver"
import { OWNER } from "./write.fixtures"

afterEach(cleanLeverageRigs)

type Rig = ReturnType<typeof makeLeverageRig>

/** The leverage `main` has on `coin` on `network`, as the venue reports it for the market. */
function leverageOn(rig: Rig, coin: string, network: "testnet" | "mainnet" = "testnet"): unknown {
  const state = network === "testnet" ? rig.fake.testnet : rig.fake.mainnet
  return (state.account(OWNER).activeAssetAnswer(coin) as { leverage: unknown }).leverage
}

describe("setting a leverage", () => {
  test("sets it on the market: the result names the change, the row is a confirmed leverage and the venue reports it", async () => {
    const rig = makeLeverageRig()
    const result = await rig.run(leverageArgs({ leverage: 7, mode: "isolated" }))

    const [row] = await rig.rows()
    expect(result).toEqual({
      network: "testnet",
      account: OWNER,
      coin: "BTC",
      kind: "leverage",
      hash: row!.hash,
      ledger_row: row!.id,
      outcome: "confirmed",
      expires_at: isoTimeMs(rig.clock.now + ACTION_VALIDITY_MS),
      note: null,
    })
    expect(row).toMatchObject({ kind: "leverage", recipient: "BTC", token: null, amount: "7", outcome: "confirmed" })
    expect(leverageOn(rig, "BTC")).toEqual({ type: "isolated", value: 7 })
    expect(rig.posts()).toHaveLength(1)
  })

  test("is what a position then reports, with the margin it holds kept, and a market without one reports it too", async () => {
    const rig = makeLeverageRig()
    await rig.run(leverageArgs({ coin: "ETH", leverage: 8, mode: "isolated" }))
    await rig.run(leverageArgs({ coin: "SOL", leverage: 4, mode: "cross" }))

    const { assetPositions } = rig.fake.testnet.account(OWNER).perpAnswer(null, rig.clock.now) as {
      assetPositions: { position: { coin: string; leverage: unknown } }[]
    }
    expect(assetPositions.find(({ position }) => position.coin === "ETH")?.position.leverage).toEqual({
      type: "isolated",
      value: 8,
      rawUsd: "50.0",
    })
    expect(leverageOn(rig, "SOL")).toEqual({ type: "cross", value: 4 })
  })

  test("a builder dex's market is signed on its own asset id, and each network keeps its own state", async () => {
    const rig = makeLeverageRig()
    await rig.run(leverageArgs({ coin: "xyz:GOLD", leverage: 2, mode: "cross" }))
    await rig.run(leverageArgs({ network: "mainnet", leverage: 9 }))
    expect(rig.posts().map(({ body }) => (body as { action: { asset: number } }).action.asset)).toEqual([110_000, 0])
    expect(leverageOn(rig, "BTC")).toEqual({ type: "cross", value: 20 })
    expect(leverageOn(rig, "BTC", "mainnet")).toEqual({ type: "cross", value: 9 })
  })

  test("the venue's refusal of the whole action fails the call with its sentence, and the row is rejected", async () => {
    const rig = makeLeverageRig()
    rig.fake.testnet.exchange.inject({ json: { status: "err", response: LEVERAGE_ABOVE_MAXIMUM } })
    await expect(rig.run(leverageArgs())).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining(`Hyperliquid testnet refused the action: ${LEVERAGE_ABOVE_MAXIMUM}`),
    })
    expect(await rig.rows()).toMatchObject([{ kind: "leverage", outcome: "rejected" }])
  })

  test("a 429 is a request the venue did not take up: the call fails as rate_limited and the row is rejected", async () => {
    const rig = makeLeverageRig()
    rig.fake.testnet.exchange.inject({ status: 429 })
    await expect(rig.run(leverageArgs())).rejects.toMatchObject({ code: "rate_limited" })
    expect(await rig.rows()).toMatchObject([{ kind: "leverage", outcome: "rejected" }])
    expect(leverageOn(rig, "BTC")).toEqual({ type: "cross", value: 20 })
  })
})

describe("moving isolated margin", () => {
  test("adding moves it into the position: the result, the row in millionths and the position's margin", async () => {
    const rig = makeLeverageRig()
    const result = await rig.run(marginArgs({ amount: "10.5" }))

    const [row] = await rig.rows()
    expect(result).toMatchObject({ kind: "margin", coin: "ETH", outcome: "confirmed", note: null, ledger_row: row!.id })
    expect(row).toMatchObject({
      kind: "margin",
      recipient: "ETH",
      token: null,
      amount: "10500000",
      outcome: "confirmed",
    })
    expect(marginOf(rig, "ETH")).toBe("60.5")
  })

  test("removing takes it out, down to nothing but never below, and the venue's refusal is thrown", async () => {
    const rig = makeLeverageRig()
    await rig.run(marginArgs({ direction: "remove", amount: "20.25" }))
    expect(marginOf(rig, "ETH")).toBe("29.75")

    await expect(rig.run(marginArgs({ direction: "remove", amount: "29.750001" }))).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining(MARGIN_TOO_LOW),
    })
    expect(marginOf(rig, "ETH")).toBe("29.75")
    await rig.run(marginArgs({ direction: "remove", amount: "29.75" }))
    expect(marginOf(rig, "ETH")).toBe("0")
    expect((await rig.rows()).map((row) => [row.amount, row.outcome])).toEqual([
      ["20250000", "confirmed"],
      ["29750001", "rejected"],
      ["29750000", "confirmed"],
    ])
  })

  test("a builder dex's market moves its own margin, and a trailing zero changes nothing", async () => {
    const rig = makeLeverageRig()
    await rig.run(marginArgs({ coin: "iso:ONLY", amount: "2.500000" }))
    expect(marginOf(rig, "iso:ONLY")).toBe("10.5")
    expect(marginOf(rig, "ETH")).toBe("50.0")
  })

  test("it asks the person where the harness has not: an administrative write is confirmed by the hook", async () => {
    const rig = makeLeverageRig()
    const asked: string[] = []
    rig.ctx = {
      ...rig.ctx,
      confirm: async ({ message }) => {
        asked.push(message)
        return false
      },
    }
    await expect(rig.run(leverageArgs())).rejects.toMatchObject({ code: "declined" })
    await expect(rig.run(marginArgs({ direction: "remove", amount: "1.5" }))).rejects.toMatchObject({
      code: "declined",
    })
    expect(asked).toEqual([
      `Set the leverage of BTC on Hyperliquid testnet to 5x, cross for ${OWNER}`,
      `Remove 1.5 USDC from the isolated margin of ETH on Hyperliquid testnet for ${OWNER}`,
    ])
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("no result or ledger row holds a key, and none holds the signature that was posted", async () => {
    const rig = makeLeverageRig()
    const result = await rig.run(marginArgs())
    const { signature } = rig.posts()[0]!.body as { signature: { r: string; s: string } }
    const shown = JSON.stringify([result, await rig.rows()])
    expect(holdsKeyMaterial(result)).toBe(false)
    for (const secret of [signature.r, signature.s]) expect(shown).not.toContain(secret)
  })
})
