import { afterAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { HYPERLIQUID_NETWORKS } from "../chains/hyperliquid"
import { isAbortError } from "../errors"
import { shown } from "../http/client.fixtures"
import { rejection } from "../rpc/client.fixtures"
import { exchangeBodyOf, type SignedVenueAction } from "../signer/sign.hyperliquid"
import { FakeVenue, type FakeExchangeFault } from "./testing"
import { Venue } from "./venue"
import { OWNER, signedBy, walletOf } from "./write.fixtures"

const wallet = walletOf()
afterAll(() => rmSync(wallet.stateDir, { recursive: true, force: true }))

const SHORT_TIMEOUT_MS = 20
const NETWORK = HYPERLIQUID_NETWORKS.find((entry) => entry.key === "testnet")!

function venueOf(fake: FakeVenue, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Venue {
  return new Venue(NETWORK, { fetch: fake.fetch, env: {}, ...options })
}

function fakeWithOrder(): FakeVenue {
  const fake = new FakeVenue()
  fake.testnet.account(OWNER).addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", oid: 1001 })
  return fake
}

/** Nothing that came back may hold the signature or the endpoint, serialized, printed or inspected. */
function expectNothingSecret(signed: SignedVenueAction, ...shownThings: unknown[]): void {
  const { signature } = exchangeBodyOf(signed)
  for (const thing of shownThings) {
    const text = thing instanceof Error ? shown(thing as never) : JSON.stringify(thing)
    for (const leaked of [signature.r, signature.s, "api.hyperliquid", "https://", "/exchange"]) {
      expect(text).not.toContain(leaked)
    }
  }
}

describe("Venue.exchange: taken up", () => {
  test("posts the signed body once to the network's exchange and returns the answer's JSON", async () => {
    const fake = fakeWithOrder()
    const signed = await signedBy(wallet, fake.now)
    const post = await venueOf(fake).exchange(signed)

    expect(post).toEqual({
      kind: "taken",
      json: { status: "ok", response: { type: "cancel", data: { statuses: ["success"] } } },
    })
    expect(fake.requests).toHaveLength(1)
    expect(fake.requests[0]).toMatchObject({
      network: "testnet",
      method: "POST",
      path: "/exchange",
      type: "cancel",
      body: JSON.parse(JSON.stringify(exchangeBodyOf(signed))),
    })
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([fake.now])
  })

  test("the venue's own err is an answer, and so is any JSON the venue gives", async () => {
    const fake = new FakeVenue()
    const signed = await signedBy(wallet, fake.now)
    const refused = await venueOf(fake).exchange(signed)
    expect(refused).toEqual({
      kind: "taken",
      json: { status: "err", response: `User or API Wallet ${OWNER.toLowerCase()} does not exist.` },
    })

    fake.injectExchange("testnet", { json: ["anything", 1] })
    expect(await venueOf(fake).exchange(signed)).toEqual({ kind: "taken", json: ["anything", 1] })
  })
})

describe("Venue.exchange: not taken up", () => {
  test.each([
    [400, "upstream_error", "Hyperliquid testnet answered HTTP 400."],
    [404, "upstream_error", "Hyperliquid testnet answered HTTP 404."],
    [422, "upstream_error", "Hyperliquid testnet answered HTTP 422."],
    [429, "rate_limited", "Hyperliquid testnet is rate limiting calls."],
  ] as const)("an HTTP %i is an error to throw, naming the network", async (status, code, message) => {
    const fake = fakeWithOrder().injectExchange("testnet", { status, body: "text from the venue" })
    const signed = await signedBy(wallet, fake.now)
    const post = await venueOf(fake).exchange(signed)

    expect(post.kind).toBe("not_taken")
    const error = post.kind === "not_taken" ? post.error : undefined
    expect(error).toMatchObject({ code, message })
    expect(fake.requests).toHaveLength(1)
    expectNothingSecret(signed, error, post)
    expect(shown(error as never)).not.toContain("text from the venue")
  })

  test("a rate limit carries the wait the venue gave", async () => {
    const fake = fakeWithOrder().injectExchange("testnet", { status: 429, headers: { "retry-after": "3" } })
    const post = await venueOf(fake).exchange(await signedBy(wallet, fake.now))
    expect(post.kind === "not_taken" && post.error).toMatchObject({
      code: "rate_limited",
      details: { retry_after_s: 3 },
      message: "Hyperliquid testnet is rate limiting calls (retry after 3 s).",
    })
  })
})

describe("Venue.exchange: unknown", () => {
  const unknown: [string, FakeExchangeFault][] = [
    ["an HTTP 500", { status: 500, body: null }],
    ["an HTTP 502", { status: 502, body: "Bad Gateway" }],
    ["an HTTP 503 from an action that was applied", { applied: { status: 503 } }],
    ["a body that is not JSON", { status: 200, body: "<html>hi</html>" }],
    ["an empty reply", { status: 200 }],
    ["a redirect", { status: 302, headers: { location: "https://elsewhere.example/" } }],
    ["a connection that failed after the action was applied", "lost"],
    ["a connection that failed before", "dropped"],
    ["no answer within the limit", "timeout"],
  ]

  test.each(unknown)("%s is unknown, once, and carries nothing to show", async (_label, fault) => {
    const fake = fakeWithOrder().injectExchange("testnet", fault)
    const signed = await signedBy(wallet, fake.now)
    const post = await venueOf(fake, { timeoutMs: SHORT_TIMEOUT_MS }).exchange(signed)

    expect(post).toEqual({ kind: "unknown" })
    expect(fake.requests).toHaveLength(1)
    expectNothingSecret(signed, post)
  })

  test("a network error that holds the body, the signature and the URL shows none of them", async () => {
    const signed = await signedBy(wallet, 1_000)
    const venue = new Venue(NETWORK, {
      env: {},
      fetch: (url, init) => Promise.reject(new TypeError(`request to ${url} failed: ${String(init.body)}`)),
    })
    const post = await venue.exchange(signed)
    expect(post).toEqual({ kind: "unknown" })
    expectNothingSecret(signed, post)
  })

  test("a cancellation while the request waits is unknown: the request may have gone", async () => {
    const fake = fakeWithOrder().injectExchange("testnet", "timeout")
    const controller = new AbortController()
    const pending = venueOf(fake, { signal: controller.signal }).exchange(await signedBy(wallet, fake.now))
    controller.abort()

    expect(await pending).toEqual({ kind: "unknown" })
    expect(fake.requests).toHaveLength(1)
  })
})

describe("Venue.exchange: before the request", () => {
  test("a cancellation before it is sent is still a cancellation, and nothing is posted", async () => {
    const fake = fakeWithOrder()
    const signed = await signedBy(wallet, fake.now)
    const venue = venueOf(fake, { signal: AbortSignal.abort() })

    expect(isAbortError(await rejection(venue.exchange(signed)))).toBe(true)
    expect(() => venue.throwIfAborted()).toThrow()
    expect(fake.requests).toHaveLength(0)
  })
})
