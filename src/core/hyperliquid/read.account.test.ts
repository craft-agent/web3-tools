import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ACCOUNT_REQUEST_TYPES, ME, accountRig, populateDexs, standardAccount } from "./read.account.fixtures"

const NEVER_READ_START = "Staking, vaults and sub-accounts are not read by this method"

describe("account of a standard account", () => {
  test("gives the role, the mode, the balances and the perp state of each dex that holds something", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    standardAccount(fake)
    const result = await account()

    expect(result).toMatchObject({
      network: "mainnet",
      address: ME.shown,
      time: "2026-06-15T12:34:56Z",
      role: { kind: "user", master: null, user: null },
      mode: { value: "default", unified: false },
      notes: [],
      balances_zero: 1,
      balances_omitted: 0,
      positions_omitted: 0,
      dexs_read: 4,
      dexs_empty: 2,
      dexs_not_asked: { count: 0, names: [] },
      dexs_not_read: [],
      dexs_not_read_omitted: 0,
    })
    expect(result.balances).toEqual([
      { coin: "USDC", token: 0, total: "1000.50", hold: "250.25", available: "750.25", entry_notional: "0.0" },
      { coin: "HYPE", token: 150, total: "12.5", hold: "0.0", available: "12.5", entry_notional: "300.0" },
    ])
    expect(result.not_read).toHaveLength(1)
    expect(result.not_read[0]).toStartWith(NEVER_READ_START)
  })

  test("a dex holds an entry with its figures, its cross part and its positions in the venue's order", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    standardAccount(fake)
    const { perps } = await account()

    expect(perps.map((perp) => perp.dex)).toEqual([
      { index: 0, name: null },
      { index: 1, name: "xyz" },
    ])
    expect(perps[0]).toMatchObject({
      account_value: "5000.0",
      withdrawable: "4000.0",
      position_notional: "37000.00",
      margin_used: "400.00",
      raw_usd: "-100.0",
      cross: { account_value: "5000.0", position_notional: "37000.00", margin_used: "400.00" },
    })
    expect(perps[0]?.positions.map((position) => position.coin)).toEqual(["BTC", "ETH"])
    expect(perps[1]).toMatchObject({ account_value: "200.0", withdrawable: "50.0", margin_used: "250.00" })
  })

  test("a long position has its figures as the venue wrote them, the return on equity in percent, and the funding with the venue's sign", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake)
    const [btc] = (await account()).perps[0]!.positions

    expect(btc).toEqual({
      coin: "BTC",
      side: "long",
      size: "0.5",
      entry: "60000.0",
      value: "31000.0",
      unrealized_pnl: "500.0",
      return_on_equity_pct: "5.25",
      leverage: { type: "cross", value: 10, raw_usd: null },
      liquidation: "45000.5",
      margin_used: "100.0",
      max_leverage: 20,
      funding: { all_time: "-12.5", since_open: "3.0", since_change: "1.5" },
    })
  })

  test("a short position has the side short and its size without the sign, and a missing liquidation price is null", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake)
    const eth = (await account()).perps[0]!.positions[1]

    expect(eth).toMatchObject({ coin: "ETH", side: "short", size: "2.0", liquidation: null })
  })

  test("an isolated position carries the raw USD of its own margin, and a builder dex's coin its prefix", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    standardAccount(fake)
    const [gold] = (await account()).perps[1]!.positions

    expect(gold).toMatchObject({ coin: "xyz:GOLD", leverage: { type: "isolated", value: 5, raw_usd: "-250.0" } })
  })
})

describe("account fees", () => {
  test("gives each rate as the venue's fraction and in exact basis points, negative for a rebate", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake)
    const { fees } = await account()

    expect(fees?.perp).toEqual({
      taker: { rate: "0.00045", bps: "4.5" },
      maker: { rate: "-0.00002", bps: "-0.2" },
    })
    expect(fees?.spot).toEqual({ taker: { rate: "0.0007", bps: "7" }, maker: { rate: "0.0004", bps: "4" } })
    expect(fees?.referral_discount).toBe("0.04")
    expect(fees?.staking_discount).toBeNull()
  })

  test("gives the base schedule as fractions and the staking discount when there is one", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake).setFees({ activeStakingDiscount: { bpsOfMaxSupply: "0.0012", discount: "0.05" } })
    const { fees } = await account()

    expect(fees?.schedule).toEqual({
      perp: { taker: "0.00045", maker: "0.00015" },
      spot: { taker: "0.0007", maker: "0.0004" },
    })
    expect(fees?.staking_discount).toEqual({ discount: "0.05", bps_of_max_supply: "0.0012" })
  })

  test("sums the volume exactly over the days the venue gives, with the days counted and the first and last date", async () => {
    const { fake, account } = accountRig()
    fake.now = Date.UTC(2026, 11, 4)
    standardAccount(fake)
    const { fees } = await account()

    expect(fees?.recent_volume).toEqual({
      taker: "16057.5",
      maker: "3108.75",
      days: 15,
      from: "2026-11-20",
      to: "2026-12-04",
    })
  })

  test("sums figures that float arithmetic gets wrong exactly", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake).setVolumes([
      { userCross: "0.1", userAdd: "0.7" },
      { userCross: "0.2", userAdd: "0.1" },
    ])
    const { fees } = await account()

    expect(fees?.recent_volume).toMatchObject({ taker: "0.3", maker: "0.8", days: 2 })
  })

  test("no days of volume are 0 with no dates", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake).setVolumes([])

    expect((await account()).fees?.recent_volume).toEqual({ taker: "0", maker: "0", days: 0, from: null, to: null })
  })
})

describe("account requests", () => {
  test("a default call asks the six reads once each, to the network it was asked about, with the address in lower case", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake)
    await account()

    expect(fake.requests.map((request) => request.network)).toEqual(Array(6).fill("mainnet"))
    expect(fake.requests.map((request) => request.type).sort()).toEqual(ACCOUNT_REQUEST_TYPES)
    for (const request of fake.requests.filter((entry) => entry.type !== "perpDexs")) {
      expect(request.body).toMatchObject({ user: ME.lower })
    }
    expect(fake.requests.find((request) => request.type === "clearinghouseState")?.body).toEqual({
      type: "clearinghouseState",
      user: ME.lower,
    })
  })

  test("each builder dex is one more request naming it, after the first six, in the venue's order", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    await account()
    const states = fake.requests.filter((request) => request.type === "clearinghouseState")

    expect(fake.requests).toHaveLength(9)
    expect(states.map((request) => (request.body as { dex?: string }).dex)).toEqual([undefined, "xyz", "abc", "pqr"])
    expect(fake.requests.slice(6).map((request) => request.type)).toEqual(Array(3).fill("clearinghouseState"))
  })

  test("with `dex` only that dex is asked beside the own dex", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    standardAccount(fake)
    const result = await account({ dex: "xyz" })
    const states = fake.requests.filter((request) => request.type === "clearinghouseState")

    expect(states.map((request) => (request.body as { dex?: string }).dex)).toEqual([undefined, "xyz"])
    expect(fake.requests).toHaveLength(7)
    expect(result.dexs_read).toBe(2)
    expect(result.perps.map((perp) => perp.dex.name)).toEqual([null, "xyz"])
    expect(result.not_read.join(" ")).toContain('Only the builder dex "xyz" was read')
  })

  test("an unknown `dex` is not_found, as for markets, and its state is never asked", async () => {
    const { fake, call } = accountRig()
    populateDexs(fake)
    const error = await toolError(call("account", { address: ME.shown, dex: "XYZ" }))
    const markets = await toolError(call("markets", { dex: "XYZ" }))

    expect(error.code).toBe("not_found")
    expect(error.message).toBe(markets.message)
    expect(error.details).toEqual(markets.details)
    expect(fake.requests.filter((request) => request.type === "clearinghouseState")).toHaveLength(1)
  })

  test("a read of testnet asks nothing of mainnet and gives testnet's own account", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake)
    fake.testnet.account(ME.lower).addBalance("USDC", { total: "7.0" })
    const result = await account({ network: "testnet" })

    expect(fake.requests.length).toBeGreaterThan(0)
    expect(fake.requests.some((request) => request.network === "mainnet")).toBe(false)
    expect(result.network).toBe("testnet")
    expect(result.balances.map((balance) => balance.total)).toEqual(["7.0"])
    expect(result.perps).toEqual([])
  })

  test("an address in lower, upper or checksum case is read, and returned in EIP-55 form", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake)

    for (const address of [ME.lower, ME.shown, `0x${ME.lower.slice(2).toUpperCase()}`]) {
      expect((await account({ address })).address).toBe(ME.shown)
    }
  })

  test("a wrong checksum or a malformed address is refused before any request", async () => {
    const { fake, call } = accountRig()
    const wrongChecksum = `${ME.shown.slice(0, -1)}${ME.shown.endsWith("d") ? "D" : "d"}`
    const bad = [wrongChecksum, "0x1234", `${ME.lower}00`, "5aaeb6053f3e94c9b9a09f33669435e7ef1beaed", "vitalik.eth"]

    for (const address of bad) {
      const error = await toolError(call("account", { address }))
      expect(error.code).toBe("invalid_argument")
    }
    expect(fake.requests).toHaveLength(0)
  })
})
