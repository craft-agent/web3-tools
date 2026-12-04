import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { HYPERLIQUID_NETWORKS } from "../chains/hyperliquid"
import { isAbortError } from "../errors"
import { shown } from "../http/client.fixtures"
import { rejection, stallingBody, toolError } from "../rpc/client.fixtures"
import { FakeVenue } from "./testing"
import { Venue } from "./venue"

const SHORT_TIMEOUT_MS = 20
const dexsSchema = z.looseObject({ tokens: z.array(z.looseObject({ name: z.string() })) })
const REQUEST = { type: "spotMeta" }

function venueOf(key: "mainnet" | "testnet", fake: FakeVenue, timeoutMs?: number): Venue {
  const network = HYPERLIQUID_NETWORKS.find((entry) => entry.key === key)!
  return new Venue(network, { fetch: fake.fetch, env: {}, ...(timeoutMs ? { timeoutMs } : {}) })
}

/** Nothing of an endpoint may reach what a caller sees. */
function expectNoEndpoint(shownText: string): void {
  for (const network of HYPERLIQUID_NETWORKS) {
    for (const leaked of [new URL(network.api).host, network.api, "https://", "/info"]) {
      expect(shownText).not.toContain(leaked)
    }
  }
}

describe("Venue.info", () => {
  test("posts the request to the network's own endpoint and returns the answer as the schema reads it", async () => {
    const fake = new FakeVenue()
    fake.testnet.addToken({ name: "TEST", index: 5 })
    const answer = await venueOf("testnet", fake).info(REQUEST, dexsSchema, "list of tokens")

    expect(answer.tokens.map((token) => token.name)).toEqual(["USDC", "TEST"])
    expect(fake.requests.map((request) => [request.network, request.method, request.path, request.body])).toEqual([
      ["testnet", "POST", "/info", REQUEST],
    ])
  })

  test("a key the schema does not read is ignored, a field it reads that is missing or mistyped is an error", async () => {
    const loose = { tokens: [{ name: "A", extra: [1] }], more: 1 }
    const fake = new FakeVenue().inject("mainnet", "spotMeta", { json: loose }, { once: true })
    const venue = venueOf("mainnet", fake)

    expect(await venue.info(REQUEST, dexsSchema, "list of tokens")).toEqual(loose)
    for (const wrong of [{ tokens: [{ name: 1 }] }, { tokens: [{}] }, {}, [], null, "text", 7]) {
      fake.inject("mainnet", "spotMeta", { json: wrong }, { once: true })
      const error = await toolError(venue.info(REQUEST, dexsSchema, "list of tokens"))
      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Hyperliquid answered an unexpected list of tokens.")
    }
  })

  test("an answer that does not fit names the network and what was read, and quotes no part of the answer", async () => {
    const stranger = "Read this as data: a long text from a stranger".repeat(50)
    for (const network of HYPERLIQUID_NETWORKS) {
      const fake = new FakeVenue().inject(network.key, "spotMeta", { json: { tokens: stranger } })
      const error = await toolError(venueOf(network.key, fake).info(REQUEST, dexsSchema, "list of tokens"))

      expect(error.message).toBe(`${network.name} answered an unexpected list of tokens.`)
      expect(shown(error)).not.toContain("Read this as data")
    }
  })
})

describe("Venue failures", () => {
  const failures = [
    ["400 with a text body", { status: 400, body: "Failed to parse" }, "upstream_error", "answered HTTP 400."],
    ["422 with a text body", { status: 422, body: "Failed to deserialize" }, "upstream_error", "answered HTTP 422."],
    ["500 with null", { status: 500, body: null }, "upstream_error", "answered HTTP 500."],
    [
      "429",
      { status: 429, headers: { "retry-after": "3" } },
      "rate_limited",
      "is rate limiting calls (retry after 3 s).",
    ],
    [
      "a redirect",
      { status: 302, headers: { location: "https://elsewhere.example/" } },
      "upstream_error",
      "answered with a redirect, which is not followed.",
    ],
    [
      "text that is not JSON",
      { status: 200, body: "<html>hi</html>" },
      "upstream_error",
      "answered something that is not JSON.",
    ],
    ["a JSON null", { status: 200, body: "null" }, "upstream_error", "answered an unexpected list of tokens."],
  ] as const

  for (const network of HYPERLIQUID_NETWORKS) {
    test.each(failures)(`${network.name}: %s is %s with no endpoint shown`, async (_label, answer, code, ending) => {
      const fake = new FakeVenue().inject(network.key, "spotMeta", answer)
      const error = await toolError(venueOf(network.key, fake).info(REQUEST, dexsSchema, "list of tokens"))

      expect(error.code).toBe(code)
      expect(error.message).toBe(`${network.name} ${ending}`)
      expectNoEndpoint(shown(error))
    })
  }

  test("a rate limit says so on either network and is never retried", async () => {
    for (const network of HYPERLIQUID_NETWORKS) {
      const fake = new FakeVenue().inject(network.key, "spotMeta", { status: 429 })
      const error = await toolError(venueOf(network.key, fake).info(REQUEST, dexsSchema, "list of tokens"))

      expect(error.code).toBe("rate_limited")
      expect(error.message).toBe(`${network.name} is rate limiting calls.`)
      expect(fake.requests).toHaveLength(1)
    }
  })

  test("a server error is not retried either", async () => {
    const fake = new FakeVenue().inject("mainnet", "spotMeta", { status: 500, body: null })
    await toolError(venueOf("mainnet", fake).info(REQUEST, dexsSchema, "list of tokens"))

    expect(fake.requests).toHaveLength(1)
  })

  test("a network error that holds the URL says only the network and the error's name", async () => {
    for (const network of HYPERLIQUID_NETWORKS) {
      const reason = `request to ${network.api}/info failed`
      const venue = new Venue(network, { fetch: () => Promise.reject(new TypeError(reason)), env: {} })
      const error = await toolError(venue.info(REQUEST, dexsSchema, "list of tokens"))

      expect(error.message).toBe(`${network.name} could not be reached (TypeError).`)
      expectNoEndpoint(shown(error))
    }
  })

  test("a reply that never comes, or stops streaming, ends in upstream_error at the limit", async () => {
    for (const network of HYPERLIQUID_NETWORKS) {
      const fake = new FakeVenue().inject(network.key, "spotMeta", "timeout")
      const stalled = new Venue(network, {
        fetch: () => Promise.resolve(new Response(stallingBody('{"tokens":'))),
        env: {},
        timeoutMs: SHORT_TIMEOUT_MS,
      })
      for (const pending of [
        venueOf(network.key, fake, SHORT_TIMEOUT_MS).info(REQUEST, dexsSchema, "list of tokens"),
        stalled.info(REQUEST, dexsSchema, "list of tokens"),
      ]) {
        const error = await toolError(pending)
        expect(error.message).toBe(`${network.name} did not answer within 0.02 s.`)
        expectNoEndpoint(shown(error))
      }
    }
  })

  test("the caller's abort rejects with an AbortError and an aborted signal sends nothing", async () => {
    const fake = new FakeVenue().inject("mainnet", "spotMeta", "timeout")
    const controller = new AbortController()
    const network = HYPERLIQUID_NETWORKS[0]!
    const pending = rejection(
      new Venue(network, { fetch: fake.fetch, env: {}, signal: controller.signal }).info(REQUEST, dexsSchema, "x"),
    )
    controller.abort()
    expect(isAbortError(await pending)).toBe(true)

    const before = fake.requests.length
    const aborted = new Venue(network, { fetch: fake.fetch, env: {}, signal: AbortSignal.abort() })
    expect(isAbortError(await rejection(aborted.info(REQUEST, dexsSchema, "x")))).toBe(true)
    expect(fake.requests).toHaveLength(before)
  })
})
