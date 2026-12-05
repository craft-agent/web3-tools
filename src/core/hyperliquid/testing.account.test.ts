import { describe, expect, test } from "bun:test"
import { FAKE_HISTORY_CAP, FAKE_NOW, FakeVenue } from "./testing"

const HOST = "api.hyperliquid.xyz"
const TESTNET_HOST = "api.hyperliquid-testnet.xyz"
const USER = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"
const NEVER_SEEN = "0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359"
const CLOID = `0x${"ab".repeat(16)}`

async function ask(fake: FakeVenue, body: unknown, host = HOST): Promise<{ status: number; json: unknown }> {
  const response = await fake.fetch(`https://${host}/info`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: response.status, json: await response.json().catch(() => undefined) }
}

describe("FakeVenue answers for an address nothing set up as the venue does", () => {
  test("is missing, in the default mode, with the base rates, zero volume for 15 days, and nothing else", async () => {
    const fake = new FakeVenue()
    const answer = (type: string, extra: object = {}) => ask(fake, { type, user: NEVER_SEEN, ...extra })

    expect((await answer("userRole")).json).toEqual({ role: "missing" })
    expect((await answer("userAbstraction")).json).toBe("default")
    expect((await answer("spotClearinghouseState")).json).toEqual({ balances: [] })
    expect((await answer("frontendOpenOrders")).json).toEqual([])
    expect((await answer("historicalOrders")).json).toEqual([])
    expect((await answer("orderStatus", { oid: 5 })).json).toEqual({ status: "unknownOid" })
    const fees = (await answer("userFees")).json as Record<string, unknown> & { dailyUserVlm: Record<string, string>[] }
    expect(fees).toMatchObject({ userCrossRate: "0.00045", userAddRate: "0.00015", activeStakingDiscount: null })
    expect(fees.dailyUserVlm).toHaveLength(15)
    expect(fees.dailyUserVlm.every((day) => day.userCross === "0.0" && day.userAdd === "0.0")).toBe(true)
    expect(fees.dailyUserVlm[0]?.date! < fees.dailyUserVlm[14]!.date!).toBe(true)
    expect((await answer("clearinghouseState")).json).toMatchObject({
      marginSummary: { accountValue: "0.0", totalNtlPos: "0.00", totalMarginUsed: "0.00" },
      withdrawable: "0.0",
      time: FAKE_NOW,
      assetPositions: [],
    })
  })

  test("setting an account up makes it a user with volume, and its address is read in any case", async () => {
    const fake = new FakeVenue()
    fake.mainnet.account(USER.toUpperCase().replace("0X", "0x")).addBalance("USDC", { total: "5.0" })
    const role = (await ask(fake, { type: "userRole", user: USER })).json
    const fees = (await ask(fake, { type: "userFees", user: USER })).json as { dailyUserVlm: { userCross: string }[] }

    expect(role).toEqual({ role: "user" })
    expect(fees.dailyUserVlm.some((day) => day.userCross !== "0.0")).toBe(true)
    expect(
      (await ask(fake, { type: "spotClearinghouseState", user: USER.toUpperCase().replace("0X", "0x") })).json,
    ).toEqual({
      balances: [{ coin: "USDC", token: 0, total: "5.0", hold: "0.0", entryNtl: "0.0" }],
    })
  })

  test("each network has its own accounts", async () => {
    const fake = new FakeVenue()
    fake.mainnet.account(USER).setMode("unifiedAccount")

    expect((await ask(fake, { type: "userAbstraction", user: USER })).json).toBe("unifiedAccount")
    expect((await ask(fake, { type: "userAbstraction", user: USER }, TESTNET_HOST)).json).toBe("default")
  })
})

describe("FakeVenue rejects what the venue rejects", () => {
  test("a user that is no address, or is missing, is 422", async () => {
    const fake = new FakeVenue()

    for (const user of ["0x1234", `${USER}0`, "vitalik.eth", 5, null]) {
      expect((await ask(fake, { type: "userRole", user })).status).toBe(422)
    }
    expect((await ask(fake, { type: "userRole" })).status).toBe(422)
  })

  test("a dex nothing lists is 500 with null for state and open orders, and the own dex is not", async () => {
    const fake = new FakeVenue()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })

    for (const type of ["clearinghouseState", "frontendOpenOrders"]) {
      expect(await ask(fake, { type, user: USER, dex: "nope" })).toEqual({ status: 500, json: null })
      expect((await ask(fake, { type, user: USER, dex: "xyz" })).status).toBe(200)
      expect((await ask(fake, { type, user: USER })).status).toBe(200)
      expect((await ask(fake, { type, user: USER, dex: 5 })).status).toBe(422)
    }
  })

  test("an order status without an order id, with one that is not a whole number or not 32 hex digits is 422", async () => {
    const fake = new FakeVenue()

    for (const oid of [undefined, "12", 1.5, `0x${"a".repeat(31)}`, null]) {
      expect((await ask(fake, { type: "orderStatus", user: USER, ...(oid === undefined ? {} : { oid }) })).status).toBe(
        422,
      )
    }
  })
})

describe("FakeAccount builders", () => {
  test("a position or an order belongs to the dex its coin's prefix names, and the spot orders to the own dex", async () => {
    const fake = new FakeVenue()
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })
    fake.mainnet
      .account(USER)
      .addPosition("BTC", { size: "0.5" })
      .addPosition("xyz:GOLD", { size: "-2.0" })
      .addOpenOrder({ coin: "@107", side: "B", price: "30.0", size: "1.0" })
      .addOpenOrder({ coin: "xyz:GOLD", side: "A", price: "2400.0", size: "1.0" })
    const state = async (dex?: string) =>
      (await ask(fake, { type: "clearinghouseState", user: USER, ...(dex ? { dex } : {}) })).json as {
        assetPositions: { position: { coin: string; szi: string } }[]
        marginSummary: { totalNtlPos: string }
      }
    const open = async (dex?: string) =>
      (
        (await ask(fake, { type: "frontendOpenOrders", user: USER, ...(dex ? { dex } : {}) })).json as {
          coin: string
        }[]
      ).map((order) => order.coin)

    expect((await state()).assetPositions.map((entry) => entry.position.coin)).toEqual(["BTC"])
    expect((await state("xyz")).assetPositions[0]?.position).toMatchObject({ coin: "xyz:GOLD", szi: "-2.0" })
    expect((await state("xyz")).marginSummary.totalNtlPos).toBe("1000.00")
    expect(await open()).toEqual(["@107"])
    expect(await open("xyz")).toEqual(["xyz:GOLD"])
  })

  test("a balance takes the index of the token the fake lists under its name, none when it lists none, or the one given", async () => {
    const fake = new FakeVenue()
    fake.mainnet.addToken({ name: "HYPE", index: 150 })
    fake.mainnet
      .account(USER)
      .addBalance("HYPE", { total: "1.0" })
      .addBalance("OTHER", { total: "1.0" })
      .addBalance("USDC", { total: "1.0", token: null })
      .addBalance("LATE", { total: "1.0", token: 9 })
    const { balances } = (await ask(fake, { type: "spotClearinghouseState", user: USER })).json as {
      balances: { coin: string; token?: number }[]
    }

    expect(balances.map((balance) => [balance.coin, balance.token])).toEqual([
      ["HYPE", 150],
      ["OTHER", undefined],
      ["USDC", undefined],
      ["LATE", 9],
    ])
  })

  test("the account's fees, role and volumes are what was set, and the volumes end at the fake's clock", async () => {
    const fake = new FakeVenue()
    fake.now = Date.UTC(2026, 11, 4)
    fake.mainnet
      .account(USER)
      .setRole("subAccount", { master: NEVER_SEEN })
      .setFees({ userAddRate: "-0.00002" })
      .setVolumes([
        { userCross: "1.0", userAdd: "2.0" },
        { userCross: "3.0", userAdd: "4.0" },
      ])
    const fees = (await ask(fake, { type: "userFees", user: USER })).json as {
      userAddRate: string
      userCrossRate: string
      dailyUserVlm: { date: string; userCross: string }[]
    }

    expect((await ask(fake, { type: "userRole", user: USER })).json).toEqual({
      role: "subAccount",
      data: { master: NEVER_SEEN },
    })
    expect(fees).toMatchObject({ userAddRate: "-0.00002", userCrossRate: "0.00045" })
    expect(fees.dailyUserVlm.map((day) => [day.date, day.userCross])).toEqual([
      ["2026-12-03", "1.0"],
      ["2026-12-04", "3.0"],
    ])
  })
})

describe("FakeAccount orders", () => {
  test("a child order, a trigger and the defaults are written as the venue writes them", async () => {
    const fake = new FakeVenue()
    fake.mainnet.account(USER).addOpenOrder({
      coin: "ETH",
      side: "A",
      price: "3000.0",
      size: "2.0",
      type: "Stop Market",
      trigger: { price: "3100.0", positionTpsl: true },
      children: [{ coin: "ETH", side: "B", price: "2000.0", size: "2.0" }],
      cloid: CLOID,
    })
    const [order] = (await ask(fake, { type: "frontendOpenOrders", user: USER })).json as Record<string, unknown>[]

    expect(order).toMatchObject({
      coin: "ETH",
      side: "A",
      limitPx: "3000.0",
      sz: "2.0",
      origSz: "2.0",
      oid: 1000,
      timestamp: FAKE_NOW,
      orderType: "Stop Market",
      tif: "Gtc",
      reduceOnly: false,
      isTrigger: true,
      triggerPx: "3100.0",
      isPositionTpsl: true,
      cloid: CLOID,
    })
    expect(order?.children).toMatchObject([{ oid: 1001, isTrigger: false, triggerPx: "0.0", triggerCondition: "N/A" }])
  })

  test("the history is newest status first and holds the newest 2000, while an order status finds any order", async () => {
    const fake = new FakeVenue()
    const account = fake.mainnet.account(USER).generateHistory(FAKE_HISTORY_CAP + 3)
    const rows = (await ask(fake, { type: "historicalOrders", user: USER })).json as {
      statusTimestamp: number
      order: { oid: number }
    }[]
    const oldest = (await ask(fake, { type: "orderStatus", user: USER, oid: 1000 + FAKE_HISTORY_CAP + 2 })).json

    expect(rows).toHaveLength(FAKE_HISTORY_CAP)
    expect(rows.every((row, place) => place === 0 || rows[place - 1]!.statusTimestamp >= row.statusTimestamp)).toBe(
      true,
    )
    expect(rows[0]?.statusTimestamp).toBe(FAKE_NOW)
    expect(oldest).toMatchObject({ status: "order", order: { status: "filled" } })
    expect(account.historyAnswer()).toHaveLength(FAKE_HISTORY_CAP)
  })

  test("an order status finds an open order as open, a historical one by id or client order id, and nothing else", async () => {
    const fake = new FakeVenue()
    fake.mainnet
      .account(USER)
      .addOpenOrder({ coin: "BTC", side: "B", price: "1.0", size: "1.0", oid: 11 })
      .addHistoricalOrder(
        { coin: "BTC", side: "B", price: "1.0", size: "1.0", oid: 12, cloid: CLOID },
        "canceled",
        5000,
      )
    const status = async (oid: unknown) => (await ask(fake, { type: "orderStatus", user: USER, oid })).json

    expect(await status(11)).toMatchObject({ status: "order", order: { status: "open", statusTimestamp: FAKE_NOW } })
    expect(await status(12)).toMatchObject({ order: { status: "canceled", statusTimestamp: 5000 } })
    expect(await status(CLOID.toUpperCase().replace("0X", "0x"))).toMatchObject({ order: { order: { oid: 12 } } })
    expect(await status(13)).toEqual({ status: "unknownOid" })
    expect(await status(`0x${"cd".repeat(16)}`)).toEqual({ status: "unknownOid" })
  })
})

describe("FakeVenue answers activeAssetData", () => {
  const leverage = async (fake: FakeVenue, coin: unknown, user = USER) =>
    ask(fake, { type: "activeAssetData", user, coin }, TESTNET_HOST)

  test("with the leverage a test set, else the position's, else cross at the usual maximum, for any address", async () => {
    const fake = new FakeVenue()
    expect((await leverage(fake, "BTC", NEVER_SEEN)).json).toMatchObject({ leverage: { type: "cross", value: 20 } })
    fake.testnet.account(USER).addPosition("ETH", { size: "1", leverage: { type: "isolated", value: 7 } })
    expect((await leverage(fake, "ETH")).json).toMatchObject({ leverage: { type: "isolated", value: 7 } })
    fake.testnet.account(USER).setLeverage("ETH", { type: "cross", value: 3 })
    expect((await leverage(fake, "ETH")).json).toMatchObject({ leverage: { type: "cross", value: 3 } })
    expect((await leverage(fake, "BTC")).json).toMatchObject({ leverage: { value: 20 } })
  })

  test("is 422 for a coin that is no string or a missing one, and 500 with null for a coin it does not list", async () => {
    const fake = new FakeVenue()
    expect((await leverage(fake, 5)).status).toBe(422)
    expect((await ask(fake, { type: "activeAssetData", user: USER }, TESTNET_HOST)).status).toBe(422)
    expect(await leverage(fake, "NOPE")).toEqual({ status: 500, json: null })
  })
})
