import { describe, expect, test } from "bun:test"
import { HYPERLIQUID_NETWORKS } from "../chains/hyperliquid"
import { shown } from "../http/client.fixtures"
import { toolError } from "../rpc/client.fixtures"
import { readRig } from "./read.fixtures"
import { HOUR, bodiesOf, iso } from "./read.paging.fixtures"

const END = Date.UTC(2026, 5, 15)

const READS = [
  ["book", "l2Book", { coin: "BTC" }],
  ["candles", "candleSnapshot", { coin: "BTC", interval: "1h", limit: 5 }],
  ["funding", "fundingHistory", { coin: "BTC", limit: 5 }],
] as const

function fundingRow(hourAt: number, changes: Record<string, unknown> = {}) {
  return { coin: "BTC", fundingRate: "0.00001", premium: "0.0001", time: hourAt + 3, ...changes }
}

describe("book, candles and funding failures name the network and never the endpoint", () => {
  test("a rate limit is rate_limited on either network, with the venue's wait", async () => {
    for (const network of HYPERLIQUID_NETWORKS) {
      for (const [method, type, args] of READS) {
        const { fake, call } = readRig()
        fake.inject(network.key, type, { status: 429, headers: { "retry-after": "5" } })
        const error = await toolError(call(method, { network: network.key, ...args }))

        expect(error.code).toBe("rate_limited")
        expect(error.message).toBe(`${network.name} is rate limiting calls (retry after 5 s).`)
        for (const leaked of [new URL(network.api).host, "https://", "/info"])
          expect(shown(error)).not.toContain(leaked)
      }
    }
  })

  test("HTTP 500, 422 and 400 are upstream_error, whatever they carry", async () => {
    const answers = [
      { status: 500, body: null },
      { status: 422, body: "Failed to deserialize the JSON body into the target type" },
      { status: 400, body: "Failed to parse" },
    ]
    for (const answer of answers) {
      for (const [method, type, args] of READS) {
        const { fake, call } = readRig()
        fake.inject("mainnet", type, answer)
        const error = await toolError(call(method, args))

        expect(error.code).toBe("upstream_error")
        expect(error.message).toBe(`Hyperliquid answered HTTP ${answer.status}.`)
      }
    }
  })

  test("a failed page is not retried, and one page is one data request after the listing", async () => {
    for (const [method, type, args] of READS) {
      const { fake, call } = readRig()
      fake.inject("mainnet", type, { status: 429 })
      await toolError(call(method, args))

      expect(bodiesOf(fake, type)).toHaveLength(1)
      expect(fake.requests.map((request) => request.type)).toEqual(["metaAndAssetCtxs", type])
    }
  })

  test("a read of testnet asks nothing of mainnet, for each method", async () => {
    const { fake, call } = readRig()
    for (const [method, , args] of READS) await call(method, { network: "testnet", ...args })

    expect(fake.requests.map((request) => request.type)).toEqual([
      "metaAndAssetCtxs",
      "l2Book",
      "metaAndAssetCtxs",
      "candleSnapshot",
      "metaAndAssetCtxs",
      "fundingHistory",
    ])
    expect(fake.requests.every((request) => request.network === "testnet")).toBe(true)
  })
})

describe("funding reads an answer that does not fit as an error", () => {
  const wrong = [
    ["a row of another coin", [fundingRow(END - HOUR, { coin: "ETH" })]],
    ["rows out of order", [fundingRow(END - HOUR), fundingRow(END - 2 * HOUR)]],
    ["the same time twice", [fundingRow(END - HOUR), fundingRow(END - HOUR)]],
    ["a rate that is no decimal", [fundingRow(END - HOUR, { fundingRate: "high" })]],
    ["a rate in an exponent", [fundingRow(END - HOUR, { fundingRate: "1e-5" })]],
    ["a rate that is a number", [fundingRow(END - HOUR, { fundingRate: 0.00001 })]],
    ["a premium that is missing", [fundingRow(END - HOUR, { premium: undefined })]],
    ["a time that is a text", [fundingRow(END - HOUR, { time: "now" })]],
    ["an object", {}],
    ["null", null],
  ] as const

  test.each(wrong)("%s", async (_label, json) => {
    const { fake, call } = readRig()
    fake.inject("mainnet", "fundingHistory", { json })
    const error = await toolError(call("funding", { coin: "BTC", end: iso(END), limit: 5 }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected list of funding rows.")
  })

  test("keys the venue adds are ignored", async () => {
    const { fake, funding } = readRig()
    fake.inject("mainnet", "fundingHistory", { json: [{ ...fundingRow(END - HOUR), added: [1] }] })

    expect((await funding({ coin: "BTC", end: iso(END), limit: 5 })).rows).toHaveLength(1)
  })
})

describe("a funding cursor", () => {
  async function firstPage() {
    const rig = readRig()
    const page = await rig.funding({ coin: "BTC", start: "2026-06-01", end: iso(END), limit: 5 })
    return { ...rig, cursor: page.next_cursor! }
  }

  test("continues the read when it is used as given with the same arguments", async () => {
    const { funding, cursor } = await firstPage()
    const next = await funding({ coin: "BTC", start: "2026-06-01", cursor, limit: 5 })

    expect(next.window.start).toBe("2026-06-01T00:00:00Z")
    expect(next.window.end).toBe("2026-06-14T18:59:59Z")
    expect(next.page?.to).toBe("2026-06-14T18:00:00Z")
  })

  test("made for another coin, network or method is refused", async () => {
    const { call, cursor } = await firstPage()
    const candles = await call("candles", { coin: "BTC", interval: "1h", start: "2026-06-01", end: iso(END), limit: 5 })
    const cases: [Record<string, unknown>, string][] = [
      [{ coin: "ETH", cursor }, "another coin"],
      [{ coin: "BTC", network: "testnet", cursor }, "another network"],
      [{ coin: "BTC", cursor: candles.candles?.next_cursor }, "another method"],
      [{ coin: "BTC", start: "2026-06-02", cursor }, "another window"],
    ]
    for (const [args, message] of cases) {
      const error = await toolError(call("funding", args))

      expect(error.code).toBe("invalid_argument")
      expect(error.message).toContain(message)
    }
  })

  test("with an `end`, or a start after it, is refused before any request", async () => {
    const { call, cursor, fake } = await firstPage()
    const before = fake.requests.length

    await toolError(call("funding", { coin: "BTC", cursor, end: iso(END) }))
    await toolError(call("funding", { coin: "BTC", start: "2026-06-02", end: "2026-06-01" }))
    await toolError(call("funding", { coin: "BTC", end: iso(END + 2 * HOUR * 24) }))
    expect(fake.requests.length).toBe(before)
  })
})
