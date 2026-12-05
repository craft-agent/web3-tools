import { describe, expect, test } from "bun:test"
import { HYPERLIQUID_NETWORKS } from "../chains/hyperliquid"
import { shown } from "../http/client.fixtures"
import { toolError } from "../rpc/client.fixtures"
import { ME } from "./read.account.fixtures"
import { BASE, HOUR, SECOND, isoMs } from "./read.history.fixtures"
import { bodiesOf } from "./read.paging.fixtures"
import { REVIEW_PAYMENTS_REQUESTS } from "./read.review.schema"
import { WINDOW, mixedRig, reviewRig } from "./read.review.fixtures"

const FILLS = "userFillsByTime"
const PAYMENTS = "userFunding"
const ADVICE = ["should", "recommend", "warning", "too high", "risk"]
const EARLY = Date.UTC(2026, 0, 1)

type Row = Record<string, unknown>

/** Every string a value holds, keys excluded. */
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) return value.flatMap(stringsOf)
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(stringsOf)
  return []
}

function goodRows() {
  const { fake } = reviewRig()
  const account = fake.mainnet
    .account(ME.lower)
    .addFill({ coin: "BTC", side: "B", price: "10.0", size: "1.0", time: BASE + 1 })
    .addFundingPayment({ coin: "BTC", time: BASE + 1, usdc: "-1.0" })
  return {
    fill: account.fillsByTimeAnswer(0, BASE + HOUR, false)[0] as Row,
    payment: account.paymentsAnswer(0, BASE + HOUR)[0] as Row,
  }
}

async function failure(type: string, json: unknown) {
  const { fake, call } = reviewRig()
  fake.inject("mainnet", type, { json })
  return toolError(call("review", { address: ME.shown, ...WINDOW }))
}

describe("review says no word of advice or judgment", () => {
  test("in a review that read everything, one that was cut, an empty one and one of a coin", async () => {
    const mixed = mixedRig()
    const cut = reviewRig()
    cut.fake.mainnet
      .account(ME.lower)
      .addFillRun({ count: 6000, from: EARLY, stepMs: SECOND })
      .addFundingPayments({ coin: "BTC", count: 2500, from: EARLY, usdc: "-0.1" })
    const long = { start: isoMs(EARLY), end: isoMs(EARLY + 2500 * HOUR) }
    const results = [
      await mixed.review(WINDOW),
      await mixed.review({ ...WINDOW, coin: "BTC" }),
      await cut.review(long),
      await reviewRig().review(WINDOW),
    ]
    const text = results.flatMap(stringsOf).join("\n").toLowerCase()

    expect(text.length).toBeGreaterThan(0)
    for (const word of ADVICE) expect(text).not.toContain(word)
  })
})

describe("review failures name the network and never the endpoint", () => {
  test.each([FILLS, PAYMENTS])("a rate limit of %s is rate_limited on either network", async (type) => {
    for (const network of HYPERLIQUID_NETWORKS) {
      const { fake, call } = reviewRig()
      fake.inject(network.key, type, { status: 429, headers: { "retry-after": "5" } })
      const error = await toolError(call("review", { address: ME.shown, network: network.key, ...WINDOW }))

      expect(error.code).toBe("rate_limited")
      expect(error.message).toBe(`${network.name} is rate limiting calls (retry after 5 s).`)
      for (const leaked of [new URL(network.api).host, "https://", "/info"]) expect(shown(error)).not.toContain(leaked)
    }
  })

  test.each([FILLS, PAYMENTS])("HTTP 500 of %s is upstream_error, whatever it carries", async (type) => {
    const { fake, call } = reviewRig()
    fake.inject("mainnet", type, { status: 500, body: "details of the venue" })
    const error = await toolError(call("review", { address: ME.shown, ...WINDOW }))

    expect(error.message).toBe("Hyperliquid answered HTTP 500.")
    expect(shown(error)).not.toContain("details of the venue")
  })

  test("a failure of one series stops the other from asking more, and nothing is retried", async () => {
    const { fake, call } = reviewRig()
    fake.mainnet.account(ME.lower).addFundingPayments({ coin: "BTC", count: 2500, from: EARLY, usdc: "0.1" })
    fake.inject("mainnet", FILLS, { status: 429 })
    const error = await toolError(
      call("review", { address: ME.shown, start: isoMs(EARLY), end: isoMs(EARLY + 2500 * HOUR) }),
    )

    expect(error.code).toBe("rate_limited")
    expect(bodiesOf(fake, FILLS)).toHaveLength(1)
    expect(bodiesOf(fake, PAYMENTS).length).toBeLessThan(REVIEW_PAYMENTS_REQUESTS)
  })

  test("a read of testnet asks nothing of mainnet", async () => {
    const { fake, call } = mixedRig()
    await call("review", { address: ME.shown, network: "testnet", ...WINDOW })

    expect(fake.requests).toHaveLength(2)
    expect(fake.requests.every((request) => request.network === "testnet")).toBe(true)
  })
})

describe("review reads an answer that does not fit as an error, never as an empty review", () => {
  const fills: [string, (row: Row) => unknown][] = [
    ["a side the venue does not use", (row) => ({ ...row, side: "X" })],
    ["a price that is no decimal", (row) => ({ ...row, px: "1e5" })],
    ["a fee that is missing", (row) => ({ ...row, fee: undefined })],
    ["a builder fee that is no decimal", (row) => ({ ...row, builderFee: "much" })],
  ]
  const payments: [string, (row: Row) => unknown][] = [
    ["a row that is not funding", (row) => ({ ...row, delta: { ...(row.delta as Row), type: "liquidation" } })],
    ["an amount that is no decimal", (row) => ({ ...row, delta: { ...(row.delta as Row), usdc: "lots" } })],
    ["a time that is a text", (row) => ({ ...row, time: "now" })],
  ]

  test.each(fills)("fills, %s", async (_label, change) => {
    const error = await failure(FILLS, [change(goodRows().fill)])

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected list of fills.")
  })

  test.each(payments)("payments, %s", async (_label, change) => {
    const error = await failure(PAYMENTS, [change(goodRows().payment)])

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected list of funding payments.")
  })

  test("null and an object are no list, for either series", async () => {
    for (const [type, what] of [
      [FILLS, "list of fills"],
      [PAYMENTS, "list of funding payments"],
    ]) {
      for (const json of [null, {}, "[]", 5]) {
        expect((await failure(type!, json)).message).toBe(`Hyperliquid answered an unexpected ${what}.`)
      }
    }
  })

  test("a funding payment of a coin written as a spot pair is an unexpected answer, not a dropped row", async () => {
    const { payment } = goodRows()
    const error = await failure(PAYMENTS, [{ ...payment, delta: { ...(payment.delta as Row), coin: "@5" } }])

    expect(error.message).toBe("Hyperliquid answered an unexpected list of funding payments.")
  })

  test("keys the venue adds are ignored", async () => {
    const { fake, review } = reviewRig()
    const { fill, payment } = goodRows()
    fake.inject("mainnet", FILLS, { json: [{ ...fill, added: { deep: [1] } }] })
    fake.inject("mainnet", PAYMENTS, { json: [{ ...payment, added: 1 }] })

    expect((await review(WINDOW)).totals).toMatchObject({ fills: 1, funding: { payments: 1, net: "-1" } })
  })
})
