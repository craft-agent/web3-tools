import { describe, expect, test } from "bun:test"
import { FAKE_LEDGER_CAP, FAKE_LEDGER_TYPES, FAKE_PAYMENTS_CAP, FakeVenue, fakeLedgerDelta } from "./testing"

const USER = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"
const NEVER_SEEN = "0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359"
const BASE = Date.UTC(2026, 5, 10)
const EVER = Number.MAX_SAFE_INTEGER
const PERIODS = ["day", "week", "month", "allTime", "perpDay", "perpWeek", "perpMonth", "perpAllTime"]

async function ask(fake: FakeVenue, body: unknown): Promise<{ status: number; json: unknown }> {
  const response = await fake.fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: response.status, json: await response.json().catch(() => undefined) }
}

describe("FakeVenue's funding payments, ledger and portfolio of an account", () => {
  test("an address nothing set up has no payments or ledger updates, and a portfolio of eight empty periods", async () => {
    const fake = new FakeVenue()
    const answer = async (type: string) =>
      (await ask(fake, { type, user: NEVER_SEEN, startTime: 0, endTime: EVER })).json

    expect(await answer("userFunding")).toEqual([])
    expect(await answer("userNonFundingLedgerUpdates")).toEqual([])
    const portfolio = (await answer("portfolio")) as [string, Record<string, unknown>][]
    expect(portfolio.map(([period]) => period)).toEqual(PERIODS)
    for (const [, series] of portfolio) {
      expect(series).toEqual({ accountValueHistory: [], pnlHistory: [], vlm: "0.0" })
    }
  })

  test("funding payments are answered oldest first, 500 a response, of every dex", async () => {
    const fake = new FakeVenue()
    fake.mainnet
      .account(USER)
      .addFundingPayments({ coin: "BTC", from: BASE, count: 600, usdc: "-0.5" })
      .addFundingPayment({ coin: "xyz:GOLD", time: BASE - 1, usdc: "1.0", samples: null })
    const rows = (await ask(fake, { type: "userFunding", user: USER, startTime: 0 })).json as {
      time: number
      delta: Record<string, unknown>
    }[]

    expect(rows).toHaveLength(FAKE_PAYMENTS_CAP)
    expect(rows[0]).toMatchObject({ time: BASE - 1, delta: { type: "funding", coin: "xyz:GOLD", usdc: "1.0" } })
    expect(rows[0]?.delta).not.toHaveProperty("nSamples")
    expect(rows[1]?.delta).toMatchObject({ coin: "BTC", szi: "1.0", nSamples: 1 })
  })

  test("ledger updates are oldest first, up to a cap a test can set, 2000 by default", async () => {
    const fake = new FakeVenue()
    const account = fake.mainnet.account(USER)
    for (let index = 0; index < 2100; index++) {
      account.addLedgerUpdate({ time: BASE + index, delta: fakeLedgerDelta("deposit") })
    }
    const read = async () =>
      (await ask(fake, { type: "userNonFundingLedgerUpdates", user: USER, startTime: BASE })).json as unknown[]

    expect(await read()).toHaveLength(FAKE_LEDGER_CAP)
    account.setLedgerCap(500)
    expect(await read()).toHaveLength(500)
  })

  test("a delta has a sample of every type the venue gives, and one it does not, and fields override a sample", () => {
    expect(FAKE_LEDGER_TYPES).toEqual(
      expect.arrayContaining([
        "deposit",
        "withdraw",
        "send",
        "liquidation",
        "vaultWithdraw",
        "rewardsClaim",
        "futureUpdate",
      ]),
    )
    expect(FAKE_LEDGER_TYPES.at(-1)).toBe("futureUpdate")
    expect(fakeLedgerDelta("deposit", { usdc: "9.0" })).toEqual({ type: "deposit", usdc: "9.0" })
    expect(fakeLedgerDelta("somethingNew", { a: 1 })).toEqual({ type: "somethingNew", a: 1 })
    for (const type of FAKE_LEDGER_TYPES) expect(fakeLedgerDelta(type).type).toBe(type)
  })

  test("a portfolio period can be set, dropped, and one the venue lacks added after the others", async () => {
    const fake = new FakeVenue()
    fake.mainnet
      .account(USER)
      .setPortfolioPeriod("day", { accountValue: [[BASE, "1.0"]], pnl: [[BASE, "0.5"]], volume: "7.0" })
      .setPortfolioPeriod("yearToDate", { accountValue: [], pnl: [] })
      .dropPortfolioPeriod("week")
    const portfolio = (await ask(fake, { type: "portfolio", user: USER })).json as [string, Record<string, unknown>][]

    expect(portfolio.map(([period]) => period)).toEqual([
      ...PERIODS.filter((period) => period !== "week"),
      "yearToDate",
    ])
    expect(portfolio[0]?.[1]).toEqual({ accountValueHistory: [[BASE, "1.0"]], pnlHistory: [[BASE, "0.5"]], vlm: "7.0" })
  })

  test("a request the venue would not read is 422: a missing or mistyped time, a bad user", async () => {
    const fake = new FakeVenue()
    const bodies: object[] = [
      { type: "userFunding", user: USER },
      { type: "userFunding", user: USER, startTime: 1.5 },
      { type: "userNonFundingLedgerUpdates", user: USER },
      { type: "userNonFundingLedgerUpdates", user: "nobody", startTime: 0 },
      { type: "portfolio" },
      { type: "portfolio", user: "0x12" },
    ]
    for (const body of bodies) expect((await ask(fake, body)).status).toBe(422)
  })
})
