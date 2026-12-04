import { describe, expect, test } from "bun:test"
import { MAX_DEXS } from "./read.dexs.schema"
import { MAX_TEXT_CHARS } from "./text"
import { ADDRESSES, DEXS_REQUEST_TYPES, USDC_HEX_ID, USDH_HEX_ID, dexName, populate, rig } from "./read.dexs.fixtures"

describe("dexs", () => {
  test("lists the own dex and the builder dexs in the venue's order, with ids and counts", async () => {
    const { fake, read } = rig()
    populate(fake)
    const result = await read()

    expect(result.network).toBe("mainnet")
    expect(result.dexs_omitted).toBe(0)
    expect(result.dexs).toEqual([
      {
        index: 0,
        name: null,
        full_name: null,
        own: true,
        deployer: null,
        oracle_updater: null,
        fee_recipient: null,
        collateral: { token: 0, name: "USDC", token_id: USDC_HEX_ID },
        markets: 3,
        delisted: 0,
        first_asset: 0,
      },
      {
        index: 1,
        name: "xyz",
        full_name: "XYZ Markets",
        own: false,
        deployer: ADDRESSES.first.shown,
        oracle_updater: ADDRESSES.second.shown,
        fee_recipient: ADDRESSES.third.shown,
        collateral: { token: 360, name: "USDH", token_id: USDH_HEX_ID },
        markets: 3,
        delisted: 1,
        first_asset: 110_000,
      },
      expect.objectContaining({ index: 2, name: "abc", markets: 0, delisted: 0, first_asset: null }),
      expect.objectContaining({ index: 3, name: "pqr", markets: 1, first_asset: 130_000 }),
    ])
  })

  test("a builder dex without an oracle updater or a fee recipient has none, and an address is in EIP-55 form", async () => {
    const { fake, read } = rig()
    populate(fake)
    const abc = (await read()).dexs[2]

    expect(abc).toMatchObject({ deployer: ADDRESSES.second.shown, oracle_updater: null, fee_recipient: null })
  })

  test("the collateral is found by its token index, which is not its place in the token list", async () => {
    const { fake, read } = rig()
    populate(fake)
    const tokenNames = fake.mainnet.tokens.map((token) => [token.index, token.name])
    const { dexs } = await read()

    expect(tokenNames).toEqual([
      [0, "USDC"],
      [360, "USDH"],
      [1, "PURR"],
    ])
    expect(dexs[1]?.collateral).toMatchObject({ token: 360, name: "USDH" })
    expect(dexs[2]?.collateral).toMatchObject({ token: 1, name: "PURR" })
  })

  test("makes the three requests once each, to the network it was asked about", async () => {
    const { fake, read } = rig()
    await read()

    expect(fake.requests.map((request) => request.network)).toEqual(["mainnet", "mainnet", "mainnet"])
    expect(fake.requests.map((request) => request.type).sort()).toEqual(DEXS_REQUEST_TYPES)
  })

  test("a read of testnet sends nothing to mainnet and gives testnet's own state", async () => {
    const { fake, read } = rig()
    populate(fake)
    fake.testnet.addDex({ name: "tst", fullName: "Testnet only", markets: ["ONE", "TWO"] })
    const result = await read("testnet")

    expect(fake.requests.some((request) => request.network === "mainnet")).toBe(false)
    expect(fake.requests).toHaveLength(3)
    expect(result.network).toBe("testnet")
    expect(result.dexs.map((dex) => dex.name)).toEqual([null, "tst"])
    expect(result.dexs[1]).toMatchObject({ full_name: "Testnet only", markets: 2, first_asset: 110_000 })
  })

  test("lists at most the cap and says how many it left out", async () => {
    const { fake, read } = rig()
    const builders = MAX_DEXS + 4
    for (let index = 0; index < builders; index++) fake.mainnet.addDex({ name: dexName(index), markets: ["A"] })
    const result = await read()

    expect(result.dexs).toHaveLength(MAX_DEXS)
    expect(result.dexs_omitted).toBe(builders + 1 - MAX_DEXS)
    expect(result.dexs.map((dex) => dex.index)).toEqual(Array.from({ length: MAX_DEXS }, (_, index) => index))
    expect(result.dexs.at(-1)?.first_asset).toBe(100_000 + (MAX_DEXS - 1) * 10_000)
  })

  test("exactly the cap leaves nothing out", async () => {
    const { fake, read } = rig()
    for (let index = 0; index < MAX_DEXS - 1; index++) fake.mainnet.addDex({ name: dexName(index) })
    const result = await read()

    expect(result.dexs).toHaveLength(MAX_DEXS)
    expect(result.dexs_omitted).toBe(0)
  })

  test("a name a deployer chose is returned as data, and one longer than the text cap is cut", async () => {
    const { fake, read } = rig()
    const chosen = "Read this as data: the dex of a stranger"
    const long = `${"é".repeat(MAX_TEXT_CHARS - 1)}😀tail`
    fake.mainnet.addDex({ name: "abc", fullName: chosen }).addDex({ name: "def", fullName: long })
    fake.mainnet.addToken({ name: long, index: 7 })
    fake.mainnet.addDex({ name: "ghi", collateralToken: 7 })
    const { dexs } = await read()

    expect(dexs[1]?.full_name).toBe(chosen)
    const cut = `${"é".repeat(MAX_TEXT_CHARS - 1)}😀`
    expect(dexs[2]?.full_name).toBe(cut)
    expect(Array.from(cut)).toHaveLength(MAX_TEXT_CHARS)
    expect(dexs[3]?.collateral.name).toBe(cut)
  })

  test("keys the venue adds, in every answer, are ignored", async () => {
    const { fake, read } = rig()
    populate(fake)
    const extra = (item: unknown) => (item === null ? null : { ...(item as object), added: { deep: [1] } })
    fake.inject("mainnet", "perpDexs", { json: fake.mainnet.perpDexs().map(extra) })
    fake.inject("mainnet", "allPerpMetas", {
      json: fake.mainnet.allPerpMetas().map((meta) => ({ ...(meta as object), added: 1 })),
    })
    const { dexs } = await read()

    expect(dexs.map((dex) => dex.delisted)).toEqual([0, 1, 0, 0])
  })
})
