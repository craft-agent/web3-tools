import { afterEach, describe, expect, test } from "bun:test"
import { checkPin } from "../../entry/pin"
import { MAX_FACTS, wholeCallDescription } from "../describe"
import { addMarkets, SPOT_INDEX } from "./cancel.fixtures"
import {
  CLOID_1,
  CLOID_2,
  OID_1,
  OID_2,
  cancelArgs,
  cleanCancelRigs,
  makeCancelRig,
  type CancelRig,
} from "./cancel.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanCancelRigs)

function rigWithMarkets(): CancelRig {
  const rig = makeCancelRig()
  addMarkets(rig)
  return rig
}

const whole = (rig: CancelRig, args: Record<string, unknown>) => wholeCallDescription(rig.tool, args, rig.ctx)

describe("what a cancel's prompt shows", () => {
  test("the effect first, then the market and how many orders, with the ids as the text", async () => {
    const approval = await rigWithMarkets().approve(cancelArgs())
    expect(approval.description).toEqual({
      headline: 'Cancel "2" orders on "Hyperliquid testnet"',
      facts: [
        { label: "Effect", value: "reduce" },
        { label: "Market", value: "BTC (perp)" },
        { label: "Orders", value: "2 orders" },
      ],
      text: { label: "Order ids", body: `${OID_1}\n${OID_2}` },
    })
    expect(approval.pin).toBeDefined()
  })

  test("one order is named in the singular, on mainnet by the network's own name", async () => {
    const approval = await rigWithMarkets().approve(cancelArgs({ network: "mainnet", oids: [OID_1] }))
    expect(approval.description).toMatchObject({
      headline: 'Cancel "1" order on "Hyperliquid"',
      facts: [{ label: "Effect" }, { label: "Market" }, { label: "Orders", value: "1 order" }],
    })
  })

  test("client ids are one a line under their own label, and the ids keep the order given", async () => {
    const approval = await rigWithMarkets().approve(cancelArgs({ oids: undefined, cloids: [CLOID_2, CLOID_1] }))
    expect(approval.description?.text).toEqual({ label: "Client order ids", body: `${CLOID_2}\n${CLOID_1}` })
    const ten = Array.from({ length: 10 }, (_, place) => `0x${place.toString(16).padStart(32, "0")}`)
    const many = await rigWithMarkets().approve(cancelArgs({ oids: undefined, cloids: ten }))
    expect(many.description?.text).toEqual({ label: "Client order ids", body: ten.join("\n") })
    expect(many.description?.text?.omitted).toBeUndefined()
  })

  test("a builder dex's perp names the dex, and a spot pair says it is spot", async () => {
    const rig = rigWithMarkets()
    const dex = await rig.approve(cancelArgs({ coin: "GOLD", dex: "xyz", oids: [3001] }))
    expect(dex.description?.facts[1]).toEqual({ label: "Market", value: "xyz:GOLD (perp on the dex xyz)" })
    const spot = await rig.approve(cancelArgs({ coin: "PURR/USDC", oids: [3002] }))
    expect(spot.description?.facts[1]).toEqual({ label: "Market", value: `@${SPOT_INDEX} (spot)` })
  })

  test("the market is shown as the venue names it, not as the model gave it", async () => {
    const rig = rigWithMarkets()
    const approval = await rig.approve(cancelArgs({ coin: "GOLD", dex: "xyz", oids: [3001] }))
    expect(approval.description?.facts[1]?.value).toStartWith("xyz:GOLD")
    expect(approval.resources).toEqual([`account:testnet/${OWNER}`, "market:testnet/dex/xyz/GOLD"])
  })

  test("keeps within the facts a prompt shows, and no fact moves with the market or the clock", async () => {
    const rig = rigWithMarkets()
    const description = await whole(rig, cancelArgs())
    expect(description?.facts.length).toBeLessThanOrEqual(MAX_FACTS)
    expect(JSON.stringify(description)).not.toMatch(/fee|price|balance/i)
  })
})

describe("what a cancel's description is the same for", () => {
  test("the same arguments, whatever the clock, the books and the account's orders do", async () => {
    const rig = rigWithMarkets()
    const first = await whole(rig, cancelArgs())
    rig.clock.now += 3_600_000
    rig.fake.now = rig.clock.now
    rig.fake.testnet.account(OWNER).cancelOpenOrder((order) => order.oid === OID_1, rig.clock.now)
    const second = await whole(rig, cancelArgs())
    expect(first).toBeDefined()
    expect(second).toEqual(first)
    expect(first?.pins).toEqual({
      network: "testnet",
      sender: OWNER,
      action: JSON.stringify({
        type: "cancel",
        cancels: [
          { a: 0, o: OID_1 },
          { a: 0, o: OID_2 },
        ],
      }),
    })
  })

  test("the pin holds no nonce and no expiry", async () => {
    const description = await whole(rigWithMarkets(), cancelArgs())
    expect(JSON.stringify(description?.pins)).not.toMatch(/nonce|expires/i)
  })

  test("a client-id cancel pins cancelByCloid with the asset and the ids", async () => {
    const description = await whole(rigWithMarkets(), cancelArgs({ oids: undefined, cloids: [CLOID_1] }))
    expect(description?.pins?.action).toBe(
      JSON.stringify({ type: "cancelByCloid", cancels: [{ asset: 0, cloid: CLOID_1 }] }),
    )
  })
})

describe("what changes the pin", () => {
  test("another id, another order of the ids, another market, another network and another sender", async () => {
    const rig = rigWithMarkets()
    const pinOf = async (changes: Record<string, unknown>) => (await rig.approve(cancelArgs(changes))).pin
    const base = await pinOf({})
    expect(await pinOf({})).toBe(base)
    const others = [
      await pinOf({ oids: [OID_1] }),
      await pinOf({ oids: [OID_2, OID_1] }),
      await pinOf({ oids: [OID_1, 9999] }),
      await pinOf({ oids: undefined, cloids: [CLOID_1, CLOID_2] }),
      await pinOf({ coin: "ETH" }),
      await pinOf({ coin: "xyz:GOLD" }),
      await pinOf({ network: "mainnet" }),
    ]
    expect(new Set([base, ...others]).size).toBe(others.length + 1)
    for (const pin of [base, ...others]) expect(pin).toBeDefined()
  })

  test("another sender: the same arguments by another wallet pin another prompt", async () => {
    const rig = rigWithMarkets()
    const savings = await rig.approve(cancelArgs({ account: "savings" }))
    const main = await rig.approve(cancelArgs())
    expect(savings.pin).not.toBe(main.pin)
    expect(savings.resources?.[0]).not.toBe(main.resources?.[0])
  })

  test("a call whose market's asset id changed between the prompt and the run is stale", async () => {
    const rig = rigWithMarkets()
    const approval = await rig.approve(cancelArgs())
    rig.fake.testnet.setOwnMarkets(["ETH", "BTC"])
    await expect(checkPin(rig.tool, cancelArgs(), rig.ctx, approval.pin)).rejects.toMatchObject({ code: "stale" })
    expect(rig.posts()).toEqual([])
  })
})
