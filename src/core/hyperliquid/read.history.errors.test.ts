import { describe, expect, test } from "bun:test"
import { HYPERLIQUID_NETWORKS } from "../chains/hyperliquid"
import { shown } from "../http/client.fixtures"
import { toolError } from "../rpc/client.fixtures"
import { ME } from "./read.account.fixtures"
import { BASE, HOUR, historyRig, isoMs } from "./read.history.fixtures"
import { fakeLedgerDelta } from "./testing"

const WINDOW = { start: isoMs(BASE), end: isoMs(BASE + HOUR) }
const EVER = Number.MAX_SAFE_INTEGER

type Row = Record<string, unknown>
type Change = (row: Row) => unknown

/** One call of each method, the request type it makes and what the venue's answer is called in the error. */
const READS = [
  ["fills", "userFillsByTime", "list of fills", WINDOW],
  ["fills", "userFills", "list of fills", {}],
  ["payments", "userFunding", "list of funding payments", WINDOW],
  ["ledger", "userNonFundingLedgerUpdates", "list of ledger updates", WINDOW],
  ["performance", "portfolio", "account portfolio", {}],
] as const

function goodRows() {
  const { fake } = historyRig()
  const account = fake.mainnet
    .account(ME.lower)
    .addFill({ coin: "BTC", side: "B", price: "10.0", size: "1.0", time: BASE + 1 })
    .addFundingPayment({ coin: "BTC", time: BASE + 1, usdc: "-1.0" })
    .addLedgerUpdate({ time: BASE + 1, delta: fakeLedgerDelta("deposit") })
    .setPortfolioPeriod("day", { accountValue: [[BASE, "1.0"]], pnl: [[BASE, "0.5"]] })
  return {
    fill: account.fillsAnswer(false)[0] as Row,
    payment: account.paymentsAnswer(0, EVER)[0] as Row,
    update: account.ledgerAnswer(0, EVER)[0] as Row,
    portfolio: account.portfolioAnswer() as unknown[][],
  }
}

async function failure(method: string, type: string, args: object, json: unknown, network = "mainnet") {
  const { fake, call } = historyRig()
  fake.inject(network as "mainnet", type, { json })
  return toolError(call(method, { address: ME.shown, network, ...args }))
}

describe("an answer of the wrong shape is an error, never an empty list", () => {
  const fillChanges: [string, Change][] = [
    ["a side the venue does not use", (row) => ({ ...row, side: "X" })],
    ["a price that is no decimal", (row) => ({ ...row, px: "1e5" })],
    ["a size that is a number", (row) => ({ ...row, sz: 1 })],
    ["a fee that is missing", (row) => ({ ...row, fee: undefined })],
    ["a trade id that is a text", (row) => ({ ...row, tid: "5" })],
    ["an order id that is a text", (row) => ({ ...row, oid: "5" })],
    ["a time past what a date holds", (row) => ({ ...row, time: 9e15 })],
    ["a taker flag that is a text", (row) => ({ ...row, crossed: "yes" })],
    ["a builder fee that is no decimal", (row) => ({ ...row, builderFee: "much" })],
  ]
  const paymentChanges: [string, Change][] = [
    ["a row that is not funding", (row) => ({ ...row, delta: { ...(row.delta as Row), type: "liquidation" } })],
    ["no delta", (row) => ({ ...row, delta: undefined })],
    ["an amount that is no decimal", (row) => ({ ...row, delta: { ...(row.delta as Row), usdc: "lots" } })],
    ["a rate that is a number", (row) => ({ ...row, delta: { ...(row.delta as Row), fundingRate: 0.1 } })],
    ["a time that is a text", (row) => ({ ...row, time: "now" })],
  ]
  const ledgerChanges: [string, Change][] = [
    ["no delta", (row) => ({ ...row, delta: undefined })],
    ["a delta with no type", (row) => ({ ...row, delta: { usdc: "1.0" } })],
    ["a type that is a number", (row) => ({ ...row, delta: { type: 5 } })],
    ["no hash", (row) => ({ ...row, hash: undefined })],
    ["a time that is negative", (row) => ({ ...row, time: -1 })],
  ]

  test.each(fillChanges)("fills, %s", async (_label, change) => {
    for (const [, type, , args] of READS.filter(([method]) => method === "fills")) {
      const error = await failure("fills", type, args, [change(goodRows().fill)])

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Hyperliquid answered an unexpected list of fills.")
    }
  })

  test.each(paymentChanges)("payments, %s", async (_label, change) => {
    const error = await failure("payments", "userFunding", WINDOW, [change(goodRows().payment)])

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected list of funding payments.")
  })

  test.each(ledgerChanges)("ledger, %s", async (_label, change) => {
    const error = await failure("ledger", "userNonFundingLedgerUpdates", WINDOW, [change(goodRows().update)])

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected list of ledger updates.")
  })

  const portfolioChanges: [string, (rows: unknown[][]) => unknown][] = [
    ["a period that is a number", (rows) => [[5, rows[0]![1]]]],
    ["a volume that is a number", (rows) => [["day", { ...(rows[0]![1] as Row), vlm: 1 }]]],
    [
      "a point whose figure is no decimal",
      () => [["day", { accountValueHistory: [[1, "x"]], pnlHistory: [[1, "1.0"]], vlm: "0.0" }]],
    ],
    ["a series that is missing", (rows) => [["day", { ...(rows[0]![1] as Row), pnlHistory: undefined }]]],
    ["a pair of one", () => [["day"]]],
    ["a period given twice", (rows) => [rows[0], rows[0]]],
  ]

  test.each(portfolioChanges)("performance, %s", async (_label, change) => {
    const error = await failure("performance", "portfolio", {}, change(goodRows().portfolio))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected account portfolio.")
  })

  test.each(READS)("%s: null and an object are no list (%s)", async (method, type, what, args) => {
    for (const json of [null, {}, "[]", 5]) {
      const error = await failure(method, type, args, json)

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe(`Hyperliquid answered an unexpected ${what}.`)
    }
  })

  test("keys the venue adds, on a row and in a delta, are ignored", async () => {
    const { fills, ledger, fake } = historyRig()
    const { fill, update } = goodRows()
    fake.inject("mainnet", "userFillsByTime", { json: [{ ...fill, added: { deep: [1] } }] })
    fake.inject("mainnet", "userNonFundingLedgerUpdates", { json: [{ ...update, added: 1 }] })

    expect((await fills(WINDOW)).rows).toHaveLength(1)
    expect((await ledger(WINDOW)).entries).toHaveLength(1)
  })
})

describe("failures name the network and never the endpoint", () => {
  test.each(READS)(
    "%s (%s): a rate limit is rate_limited on either network, and the request is not repeated",
    async (method, type, _what, args) => {
      for (const network of HYPERLIQUID_NETWORKS) {
        const { fake, call } = historyRig()
        fake.inject(network.key, type, { status: 429, headers: { "retry-after": "5" } })
        const error = await toolError(call(method, { address: ME.shown, network: network.key, ...args }))

        expect(error.code).toBe("rate_limited")
        expect(error.message).toBe(`${network.name} is rate limiting calls (retry after 5 s).`)
        expect(fake.requests.filter((request) => request.type === type)).toHaveLength(1)
        for (const leaked of [new URL(network.api).host, "https://", "/info"])
          expect(shown(error)).not.toContain(leaked)
      }
    },
  )

  test.each(READS)("%s (%s): HTTP 500 is upstream_error, whatever it carries", async (method, type, _what, args) => {
    const { fake, call } = historyRig()
    fake.inject("mainnet", type, { status: 500, body: "details of the venue" })
    const error = await toolError(call(method, { address: ME.shown, ...args }))

    expect(error.message).toBe("Hyperliquid answered HTTP 500.")
    expect(shown(error)).not.toContain("details of the venue")
  })

  test("a read of testnet asks nothing of mainnet, for each method", async () => {
    const { fake, call } = historyRig()
    for (const [method, , , args] of READS) await call(method, { address: ME.shown, network: "testnet", ...args })
    await call("fills", { address: ME.shown, network: "testnet", coin: "BTC", ...WINDOW })
    await call("payments", { address: ME.shown, network: "testnet", coin: "ETH", ...WINDOW })

    expect(fake.requests.length).toBeGreaterThan(5)
    expect(fake.requests.every((request) => request.network === "testnet")).toBe(true)
  })

  test("a bad address is refused before any request, for each method", async () => {
    const { fake, call } = historyRig()
    for (const [method, , , args] of READS) {
      for (const address of ["0x1234", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaeD"]) {
        const error = await toolError(call(method, { address, ...args }))

        expect(error.code).toBe("invalid_argument")
      }
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("a call without an address says what it needs, before any request", async () => {
    const { fake, call } = historyRig()
    for (const method of ["fills", "payments", "ledger", "performance"]) {
      const error = await toolError(call(method, {}))

      expect(error.message).toBe(`Method "${method}" needs \`address\`.`)
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("a time that is not an ISO 8601 date or date-time with a zone, or a start after the end, is refused before any request", async () => {
    const { fake, call } = historyRig()
    for (const method of ["fills", "payments", "ledger"]) {
      for (const start of ["1781000000", "yesterday", "2026-06-01T00:00:00"]) {
        expect((await toolError(call(method, { address: ME.shown, start }))).message).toContain("`start`")
      }
      const after = await toolError(call(method, { address: ME.shown, start: "2026-06-02", end: "2026-06-01" }))
      expect(after.message).toContain("`start` is after `end`")
    }
    expect(fake.requests).toHaveLength(0)
  })
})
