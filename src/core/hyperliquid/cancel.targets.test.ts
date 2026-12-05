import { afterEach, describe, expect, test } from "bun:test"
import { matchGrant, measureOf } from "../grant/match"
import type { Grant } from "../grant/model"
import { CANCEL_BOUNDS } from "./cancel.bounds"
import { addMarkets, SPOT_INDEX } from "./cancel.fixtures"
import { cancelArgs, cleanCancelRigs, makeCancelRig, type CancelRig } from "./cancel.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanCancelRigs)

const GOLD = { coin: "xyz:GOLD", oids: [3001] }
const PAIR = { coin: `@${SPOT_INDEX}`, oids: [3002] }

function rigWithMarkets(): CancelRig {
  const rig = makeCancelRig()
  addMarkets(rig)
  return rig
}

const measured = async (rig: CancelRig, changes: Record<string, unknown>) =>
  rig.tool.measure!(rig.tool.input.parse(cancelArgs(changes)), rig.ctx)

describe("what a cancel names as its targets", () => {
  test.each(["mainnet", "testnet"] as const)("a perp of the own dex on %s", async (network) => {
    const approval = await rigWithMarkets().approve(cancelArgs({ network }))
    expect(approval.resources).toEqual([`account:${network}/${OWNER}`, `market:${network}/perp/BTC`])
  })

  test.each(["mainnet", "testnet"] as const)(
    "a perp of a builder dex on %s, by prefix or by `dex`",
    async (network) => {
      const rig = rigWithMarkets()
      const expected = [`account:${network}/${OWNER}`, `market:${network}/dex/xyz/GOLD`]
      expect((await rig.approve(cancelArgs({ network, ...GOLD }))).resources).toEqual(expected)
      expect((await rig.approve(cancelArgs({ network, coin: "GOLD", dex: "xyz", oids: [3001] }))).resources).toEqual(
        expected,
      )
    },
  )

  test.each(["mainnet", "testnet"] as const)(
    "a spot pair on %s, by its index and never its ticker",
    async (network) => {
      const rig = rigWithMarkets()
      const expected = [`account:${network}/${OWNER}`, `market:${network}/spot/@${SPOT_INDEX}`]
      expect((await rig.approve(cancelArgs({ network, ...PAIR }))).resources).toEqual(expected)
      expect((await rig.approve(cancelArgs({ network, coin: "PURR/USDC", oids: [3002] }))).resources).toEqual(expected)
    },
  )

  test("the sender is shown in checksum case, whatever the wallet's address is written as", async () => {
    const approval = await rigWithMarkets().approve(cancelArgs())
    expect(approval.resources?.[0]).toBe(`account:testnet/${OWNER}`)
  })
})

describe("what a cancel measures", () => {
  test("the market's path, for a perp, a builder dex's perp and a spot pair, on both networks", async () => {
    const rig = rigWithMarkets()
    for (const network of ["mainnet", "testnet"] as const) {
      expect(await measured(rig, { network })).toEqual({ market: `${network}/perp/BTC` })
      expect(await measured(rig, { network, ...GOLD })).toEqual({ market: `${network}/dex/xyz/GOLD` })
      expect(await measured(rig, { network, ...PAIR })).toEqual({ market: `${network}/spot/@${SPOT_INDEX}` })
    }
  })

  test("is in the shape a grant reads, and a grant over a network, a kind of market or one market covers what it names", async () => {
    const rig = rigWithMarkets()
    const grant = (limits: Grant["bounds"]): Grant => ({
      id: "g",
      tool: "web3_hyperliquid_cancel",
      targets: ["*"],
      bounds: limits,
      rate: null,
      created_at: "2026-05-01T00:00:00Z",
      expires_at: "2026-07-01T00:00:00Z",
      reason: "test",
    })
    const covered = async (changes: Record<string, unknown>, market: string[]) =>
      matchGrant({
        call: {
          tool: "web3_hyperliquid_cancel",
          targets: ["*"],
          measure: measureOf(CANCEL_BOUNDS, await measured(rig, changes)),
        },
        bounds: CANCEL_BOUNDS,
        grants: [grant({ market })],
        now: new Date("2026-06-01T00:00:00Z"),
        used: () => 0,
      }).covered

    expect(await covered({}, ["testnet"])).toBe(true)
    expect(await covered({}, ["testnet/perp"])).toBe(true)
    expect(await covered({}, ["testnet/perp/BTC"])).toBe(true)
    expect(await covered({}, ["testnet/perp/ETH"])).toBe(false)
    expect(await covered({}, ["testnet/perp/BT"])).toBe(false)
    expect(await covered({}, ["mainnet"])).toBe(false)
    expect(await covered({}, ["testnet/dex", "testnet/spot"])).toBe(false)

    expect(await covered(GOLD, ["testnet/dex"])).toBe(true)
    expect(await covered(GOLD, ["testnet/dex/xyz"])).toBe(true)
    expect(await covered(GOLD, ["testnet/dex/xyz/GOLD"])).toBe(true)
    expect(await covered(GOLD, ["testnet/dex/xy"])).toBe(false)
    expect(await covered(GOLD, ["testnet/perp"])).toBe(false)

    expect(await covered(PAIR, ["testnet/spot"])).toBe(true)
    expect(await covered(PAIR, [`testnet/spot/@${SPOT_INDEX}`])).toBe(true)
    expect(await covered(PAIR, ["testnet/spot/@10"])).toBe(false)
    expect(await covered(PAIR, ["testnet/spot/PURR/USDC"])).toBe(false)
  })
})
