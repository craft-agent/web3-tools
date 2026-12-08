import { describe, expect, test } from "bun:test"
import { evmChain } from "../chains/evm"
import { RpcRefusal, evmClient } from "./client"
import {
  ALCHEMY_ENV,
  ALCHEMY_KEY,
  HELIUS_ENV,
  HELIUS_KEY,
  baseClient,
  clientsFor,
  rejection,
  toolError,
} from "./client.fixtures"
import { MASK } from "./mask"
import { fakeRpc, type FakeRpcHandler } from "./testing"

const BODY_LIMIT = 1024

function http(status: number, headers?: Record<string, string>, body: unknown = ""): FakeRpcHandler {
  return { http: { status, body, headers } }
}

/** The body Alchemy answers with, beside HTTP 403, when the key's app has `network` turned off. */
function networkOff(network: string): unknown {
  const message = `${network} is not enabled for this app. Visit this page to enable the network: https://dashboard.alchemy.com/apps/app-id-0123/networks`
  return { jsonrpc: "2.0", id: 1, error: { code: -32600, message } }
}

describe("JsonRpcClient HTTP failures", () => {
  test("a redirect is upstream_error and is never followed", async () => {
    const { client, requests } = baseClient({ m: http(302, { location: "https://elsewhere.example/" }) })
    const error = await toolError(client.call("m"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Base (public endpoint) answered with a redirect, which is not followed.")
    expect(requests).toHaveLength(1)
  })

  test("429 is rate_limited with the wait from Retry-After and a hint to set the key on the public endpoint", async () => {
    const { client } = baseClient({ m: http(429, { "retry-after": "7" }) })
    const error = await toolError(client.call("m"))

    expect(error.code).toBe("rate_limited")
    expect(error.details).toEqual({ retry_after_s: 7 })
    expect(error.message).toContain("Base (public endpoint) is rate limiting calls (retry after 7 s).")
    expect(error.message).toContain("ALCHEMY_API_KEY")
  })

  test("429 without a usable Retry-After has no wait, and Solana's hint names HELIUS_API_KEY", async () => {
    for (const headers of [undefined, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }, { "retry-after": "-3" }]) {
      const { fetch } = fakeRpc({ m: http(429, headers) })
      const error = await toolError(clientsFor(fetch, {}).solana.call("m"))

      expect(error.code).toBe("rate_limited")
      expect(error.details).toBeUndefined()
      expect(error.message).toContain("HELIUS_API_KEY")
    }
  })

  test("429 from a provider carries no hint to set the key", async () => {
    const { fetch } = fakeRpc({ m: http(429) })
    const error = await toolError(clientsFor(fetch, ALCHEMY_ENV).base.call("m"))

    expect(error.code).toBe("rate_limited")
    expect(error.message).toBe("Base (Alchemy) is rate limiting calls.")
  })

  test("401 and 403 from a provider mean the key is refused, naming its variable", async () => {
    for (const status of [401, 403]) {
      const { fetch } = fakeRpc({ m: http(status) })
      const { base, solana } = clientsFor(fetch, { ...ALCHEMY_ENV, ...HELIUS_ENV })

      const alchemy = await toolError(base.call("m"))
      expect(alchemy.code).toBe("unauthenticated")
      expect(alchemy.message).toBe("Base (Alchemy) refused the key in ALCHEMY_API_KEY.")
      expect((await toolError(solana.call("m"))).message).toBe("Solana (Helius) refused the key in HELIUS_API_KEY.")
    }
  })

  test("a 403 that says the key's app has the network turned off is forbidden and names the fix", async () => {
    const { fetch } = fakeRpc({ m: http(403, undefined, networkOff("BASE_MAINNET")) })
    const error = await toolError(clientsFor(fetch, ALCHEMY_ENV).base.call("m"))

    expect(error.code).toBe("forbidden")
    expect(error.details).toEqual({ reason: "network_off" })
    expect(error.message).toBe(
      "Alchemy took the key in ALCHEMY_API_KEY, and the key's app has Base turned off. Turn Base on in that app's network settings at Alchemy.",
    )
    for (const part of ["BASE_MAINNET", "dashboard", "app-id-0123", "http"]) expect(error.message).not.toContain(part)
  })

  test("a 403 with another reason, or with none that can be read, is still a refused key", async () => {
    const other = { jsonrpc: "2.0", id: 1, error: { code: -32600, message: "Unspecified origin not on whitelist." } }
    const bodies = [other, "<html>BASE_MAINNET is not enabled for this app.</html>", { error: "is not enabled" }, "[]"]
    for (const body of bodies) {
      const { fetch } = fakeRpc({ m: http(403, undefined, body) })
      const error = await toolError(clientsFor(fetch, ALCHEMY_ENV).base.call("m"))

      expect(error.code).toBe("unauthenticated")
      expect(error.message).toBe("Base (Alchemy) refused the key in ALCHEMY_API_KEY.")
    }
  })

  test("the same words from Helius or a public endpoint change nothing: only Alchemy turns networks off", async () => {
    const { fetch } = fakeRpc({ m: http(403, undefined, networkOff("SOLANA_MAINNET")) })
    const keyed = clientsFor(fetch, HELIUS_ENV)

    const helius = await toolError(keyed.solana.call("m"))
    expect(helius.code).toBe("unauthenticated")
    expect(helius.message).toBe("Solana (Helius) refused the key in HELIUS_API_KEY.")
    const open = await toolError(keyed.base.call("m"))
    expect(open.code).toBe("upstream_error")
    expect(open.message).toBe("Base (public endpoint) answered HTTP 403.")
  })

  test("401 from the public endpoint is only upstream_error", async () => {
    const { client } = baseClient({ m: http(401) })
    const error = await toolError(client.call("m"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Base (public endpoint) answered HTTP 401.")
  })

  test("any other non-2xx status is upstream_error naming the status", async () => {
    const { client } = baseClient({ m: http(500, undefined, "boom") })
    const error = await toolError(client.call("m"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Base (public endpoint) answered HTTP 500.")
    expect(error.message).not.toContain("boom")
  })
})

describe("JsonRpcClient reply shape", () => {
  const notAReply = "Base (public endpoint) answered something that is not a JSON-RPC reply."

  test("a body that is not JSON, or has neither result nor error, is not a JSON-RPC reply", async () => {
    for (const body of ["<html>hi</html>", "", "[1]", "null", JSON.stringify({ jsonrpc: "2.0", id: 1 })]) {
      const { client } = baseClient({ m: { http: { body } } })
      const error = await toolError(client.call("m"))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe(notAReply)
    }
  })

  test("an id that is not the request's is not a JSON-RPC reply", async () => {
    const { client } = baseClient({ m: { http: { body: { jsonrpc: "2.0", id: 99, result: 1 } } } })

    expect((await toolError(client.call("m"))).message).toBe(notAReply)
  })

  test("a body over the limit by Content-Length is refused unread", async () => {
    const { client } = baseClient(
      { m: http(200, { "content-length": "5000" }, JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 })) },
      { maxBytes: BODY_LIMIT },
    )
    const error = await toolError(client.call("m"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Base (public endpoint) answered with more than 1 KiB.")
  })

  test("a body that streams past the limit is cancelled once it is over", async () => {
    let cancelled = false
    const chunk = new TextEncoder().encode("x".repeat(600))
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(chunk),
      cancel: () => void (cancelled = true),
    })
    const { base } = clientsFor(() => Promise.resolve(new Response(body)), {}, { maxBytes: BODY_LIMIT })
    const error = await toolError(base.call("m"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Base (public endpoint) answered with more than 1 KiB.")
    expect(cancelled).toBe(true)
  })
})

describe("JsonRpcClient JSON-RPC errors", () => {
  test("an error the node answered with is an RpcRefusal with its code, message and data", async () => {
    const error = { code: -32000, message: "execution reverted", data: { reason: "no funds" } }
    const { client } = baseClient({ eth_call: { error } })
    const refusal = await rejection(client.call("eth_call"))

    expect(refusal).toBeInstanceOf(RpcRefusal)
    const { code, message, details, rpc } = refusal as RpcRefusal
    expect(code).toBe("upstream_error")
    expect(message).toBe("Base (public endpoint) refused eth_call: execution reverted")
    expect(details).toEqual({ rpc_code: -32000 })
    expect(rpc).toEqual(error)
  })

  test("a refusal message is cut to 300 characters, the rpc message is whole", async () => {
    const long = "y".repeat(500)
    const { client } = baseClient({ eth_call: { error: { code: 3, message: long } } })
    const refusal = (await rejection(client.call("eth_call"))) as RpcRefusal

    expect(refusal.message).toBe(`Base (public endpoint) refused eth_call: ${"y".repeat(300)}`)
    expect(refusal.rpc.message).toBe(long)
    expect("data" in refusal.rpc).toBe(false)
  })

  test("a method the node does not know is a refusal with -32601", async () => {
    const { client } = baseClient({})
    const refusal = (await rejection(client.call("eth_nope"))) as RpcRefusal

    expect(refusal).toBeInstanceOf(RpcRefusal)
    expect(refusal.rpc.code).toBe(-32601)
  })

  test("a provider key in a refusal is masked in the message and in rpc", async () => {
    const { fetch } = fakeRpc({
      m: {
        error: { code: -32000, message: `bad key ${ALCHEMY_KEY}`, data: { url: `https://h/?api-key=${HELIUS_KEY}` } },
      },
    })
    const { base } = clientsFor(fetch, { ...ALCHEMY_ENV, ...HELIUS_ENV })
    const refusal = (await rejection(base.call("m"))) as RpcRefusal

    expect(refusal.message).toBe(`Base (Alchemy) refused m: bad key ${MASK}`)
    expect(refusal.rpc.message).toBe(`bad key ${MASK}`)
    expect(refusal.rpc.data).toEqual({ url: `https://h/?api-key=${MASK}` })
    expect(JSON.stringify(refusal.rpc)).not.toContain(HELIUS_KEY)
    expect(JSON.stringify(refusal.rpc)).not.toContain(encodeURIComponent(HELIUS_KEY))
  })

  test("rate-limit codes and messages are rate_limited, not a refusal", async () => {
    const answers = [
      { code: -32005, message: "request rate limit exceeded" },
      { code: -32016, message: "over the limit" },
      { code: -32000, message: "Your app has exceeded its compute units per second capacity" },
      { code: 429, message: "slow down" },
      { code: -32000, message: "Too Many Requests" },
      { code: -32000, message: "daily Rate Limit reached" },
    ]
    for (const error of answers) {
      const { client } = baseClient({ m: { error } })
      const thrown = await toolError(client.call("m"))

      expect(thrown).not.toBeInstanceOf(RpcRefusal)
      expect(thrown.code).toBe("rate_limited")
      expect(thrown.message).toContain("ALCHEMY_API_KEY")
    }
  })

  test("-32016 on Solana is a node behind the slot asked for, a refusal and not rate_limited; 429 still is", async () => {
    const behind = { code: -32016, message: "Minimum context slot has not been reached" }
    const { fetch } = fakeRpc({ m: { error: behind }, limited: { error: { code: 429, message: "slow down" } } })
    const { solana } = clientsFor(fetch, {})

    const refusal = await rejection(solana.call("m"))
    expect(refusal).toBeInstanceOf(RpcRefusal)
    expect((refusal as RpcRefusal).rpc.code).toBe(-32016)
    expect((refusal as RpcRefusal).code).toBe("upstream_error")

    expect((await toolError(solana.call("limited"))).code).toBe("rate_limited")
  })

  test("-32016 on an EVM chain stays a rate limit, whatever the message", async () => {
    const { client } = baseClient({
      m: { error: { code: -32016, message: "Minimum context slot has not been reached" } },
    })

    expect((await toolError(client.call("m"))).code).toBe("rate_limited")
  })

  test("-32005 without a rate-limit message is a refusal, as nodes also use it for too many results", async () => {
    const { client } = baseClient({
      eth_getLogs: { error: { code: -32005, message: "query returned more than 10000 results" } },
    })
    const refusal = await rejection(client.call("eth_getLogs"))

    expect(refusal).toBeInstanceOf(RpcRefusal)
    expect((refusal as RpcRefusal).rpc.code).toBe(-32005)
  })

  test("a chain no provider serves gets no hint to set a key", async () => {
    const { fetch } = fakeRpc({ m: http(429) })
    const error = await toolError(evmClient(evmChain("scroll-sepolia"), { fetch, env: ALCHEMY_ENV }).call("m"))

    expect(error.message).toBe("Scroll Sepolia (public endpoint) is rate limiting calls.")
  })
})

/** A gateway's refusal: `error` under HTTP 400, in a body that carries the id of the request it answers. */
function badRequest(error: unknown, headers?: Record<string, string>): FakeRpcHandler {
  return (request) => ({ http: { status: 400, body: { jsonrpc: "2.0", id: request.id, error }, headers } })
}

describe("JsonRpcClient JSON-RPC errors under HTTP 400", () => {
  const cap = { code: -32602, message: "block range greater than 1000 max" }

  test("an error of the request's id under a 400 is an RpcRefusal that says the status it came with", async () => {
    const { client } = baseClient({ eth_getLogs: badRequest(cap) })
    const refusal = await rejection(client.call("eth_getLogs"))

    expect(refusal).toBeInstanceOf(RpcRefusal)
    const { code, message, details, rpc, httpStatus } = refusal as RpcRefusal
    expect(code).toBe("upstream_error")
    expect(message).toBe("Base (public endpoint) refused eth_getLogs: block range greater than 1000 max")
    expect(details).toEqual({ rpc_code: -32602 })
    expect(rpc).toEqual(cap)
    expect(httpStatus).toBe(400)
  })

  test("a refusal under HTTP 200 has no HTTP status", async () => {
    const { client } = baseClient({ eth_getLogs: { error: cap } })
    const refusal = (await rejection(client.call("eth_getLogs"))) as RpcRefusal

    expect(refusal.httpStatus).toBeUndefined()
  })

  test("a rate limit under a 400 is rate_limited with the wait from Retry-After, not a refusal", async () => {
    const answers = [
      { code: 429, message: "slow down" },
      { code: -32000, message: "Too Many Requests" },
    ]
    for (const error of answers) {
      const { client } = baseClient({ m: badRequest(error, { "retry-after": "7" }) })
      const thrown = await toolError(client.call("m"))

      expect(thrown).not.toBeInstanceOf(RpcRefusal)
      expect(thrown.code).toBe("rate_limited")
      expect(thrown.details).toEqual({ retry_after_s: 7 })
    }
  })

  test("a 400 that holds no error of the request's id is upstream_error naming the status, and nothing of the body", async () => {
    const bodies: FakeRpcHandler[] = [
      http(400, undefined, "<html>secret-detail</html>"),
      http(400),
      (request) => ({ http: { status: 400, body: { jsonrpc: "2.0", id: request.id, result: "secret-detail" } } }),
      { http: { status: 400, body: { jsonrpc: "2.0", id: 99, error: { code: -32602, message: "secret-detail" } } } },
      badRequest("secret-detail"),
    ]
    for (const m of bodies) {
      const { client } = baseClient({ m })
      const error = await toolError(client.call("m"))

      expect(error).not.toBeInstanceOf(RpcRefusal)
      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Base (public endpoint) answered HTTP 400.")
    }
  })

  test("a provider key in the message of a 400's error is masked", async () => {
    const { fetch } = fakeRpc({ m: badRequest({ code: -32602, message: `bad key ${ALCHEMY_KEY}` }) })
    const { base } = clientsFor(fetch, ALCHEMY_ENV)
    const refusal = (await rejection(base.call("m"))) as RpcRefusal

    expect(refusal.message).toBe(`Base (Alchemy) refused m: bad key ${MASK}`)
    expect(refusal.rpc.message).toBe(`bad key ${MASK}`)
    expect(refusal.httpStatus).toBe(400)
  })
})

describe("JsonRpcClient leaks", () => {
  test("a network error whose message holds the URL and key says only its name", async () => {
    const reason = `request to https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(HELIUS_KEY)} failed`
    const failing = () =>
      Promise.reject(new TypeError(`${reason} via https://base-mainnet.g.alchemy.com/v2 ${ALCHEMY_KEY}`))
    const { base, solana } = clientsFor(failing, { ...ALCHEMY_ENV, ...HELIUS_ENV })

    for (const client of [base, solana]) {
      const error = await toolError(client.call("m"))
      const shown = [error.message, JSON.stringify(error.details ?? null), JSON.stringify(error)].join("\n")

      expect(error.code).toBe("upstream_error")
      expect(error.message).toMatch(/^(Base \(Alchemy\)|Solana \(Helius\)) could not be reached \(TypeError\)\.$/)
      expect(error.cause).toBeUndefined()
      for (const secret of [ALCHEMY_KEY, HELIUS_KEY, encodeURIComponent(HELIUS_KEY), "helius-rpc.com", "alchemy.com"]) {
        expect(shown).not.toContain(secret)
      }
    }
  })
})
