import { afterEach, describe, expect, test } from "bun:test"
import { addMarkets } from "./cancel.fixtures"
import { OID_1, cancelArgs, cleanCancelRigs, makeCancelRig } from "./cancel.testing"

afterEach(cleanCancelRigs)

describe("what the gate refuses before anyone is asked", () => {
  test("a wallet that is not here is refused before the venue is asked anything", async () => {
    const rig = makeCancelRig()
    const args = cancelArgs({ account: "ghost" })
    const approval = await rig.approve(args)
    expect(approval.refused).toMatchObject({ code: "unauthenticated" })
    await expect(rig.run(args)).rejects.toMatchObject({ code: "unauthenticated" })
    expect(rig.fake.requests).toEqual([])
  })

  test("an account index that a lone key does not have is refused before the venue is asked anything", async () => {
    const rig = makeCancelRig()
    await expect(rig.invoke(cancelArgs({ account: "main#3" }))).rejects.toMatchObject({ code: "invalid_argument" })
    expect(rig.fake.requests).toEqual([])
  })

  test("with several wallets and no account the call fails and lists them, as the sends do", async () => {
    const rig = makeCancelRig()
    const error = await rig.invoke(cancelArgs({ account: undefined })).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: "invalid_argument", message: expect.stringContaining("main") })
    expect(rig.fake.requests).toEqual([])
  })

  test("a market the venue does not list is not_found, before anyone is asked and with nothing posted", async () => {
    const rig = makeCancelRig()
    const args = cancelArgs({ coin: "NOPE" })
    expect((await rig.approve(args)).refused).toMatchObject({ code: "not_found" })
    await expect(rig.run(args)).rejects.toMatchObject({ code: "not_found" })
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("a perp named in another case, and a market of a dex the venue does not list, are not found too", async () => {
    const rig = makeCancelRig()
    for (const changes of [{ coin: "btc" }, { coin: "GOLD", dex: "nodex" }]) {
      await expect(rig.invoke(cancelArgs(changes))).rejects.toMatchObject({ code: "not_found" })
    }
    expect(rig.posts()).toEqual([])
  })

  test("a bare spot ticker and a name two pairs share are refused with candidates, and nothing is posted", async () => {
    const rig = makeCancelRig()
    addMarkets(rig)
    rig.fake.testnet
      .addToken({ name: "AAA", index: 2 })
      .addPair({ base: "AAA", quote: "USDC", index: 5 })
      .addPair({ base: "AAA", quote: "USDC", index: 6 })
    const lower = await rig.invoke(cancelArgs({ coin: "purr/usdc" })).catch((caught: unknown) => caught)
    expect(lower).toMatchObject({
      code: "not_found",
      details: { candidates: [expect.objectContaining({ coin: "@107" })] },
    })
    const twins = await rig.invoke(cancelArgs({ coin: "AAA/USDC" })).catch((caught: unknown) => caught)
    expect(twins).toMatchObject({ code: "invalid_argument" })
    expect((twins as { details: { candidates: unknown[] } }).details.candidates).toHaveLength(2)
    expect(rig.posts()).toEqual([])
  })

  test("a spot pair with a dex, and a prefix that names another dex than `dex`, are invalid_argument", async () => {
    const rig = makeCancelRig()
    addMarkets(rig)
    for (const changes of [
      { coin: `@107`, dex: "xyz" },
      { coin: "xyz:GOLD", dex: "other" },
    ]) {
      await expect(rig.invoke(cancelArgs(changes))).rejects.toMatchObject({ code: "invalid_argument" })
    }
    expect(rig.posts()).toEqual([])
  })

  test("a delisted perp can still be canceled on, and an order already gone is no refusal", async () => {
    const rig = makeCancelRig()
    rig.fake.testnet.setOwnMarkets(["BTC", { name: "OLD", delisted: true }])
    expect((await rig.approve(cancelArgs({ coin: "OLD", oids: [OID_1] }))).refused).toBeUndefined()
  })

  test("the gate is the same refusal a run meets, so a refused call posts nothing and writes no row", async () => {
    const rig = makeCancelRig()
    await expect(rig.run(cancelArgs({ coin: "NOPE" }))).rejects.toMatchObject({ code: "not_found" })
    expect(await rig.rows()).toEqual([])
    expect(rig.posts()).toEqual([])
  })
})
