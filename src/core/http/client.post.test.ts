import { describe, expect, test } from "bun:test"
import { ToolError, isAbortError } from "../errors"
import { NEVER, rejection, stallingBody, toolError } from "../rpc/client.fixtures"
import { MASK } from "../rpc/mask"
import { COINGECKO_KEY_VARIABLE, ETHERSCAN_KEY_VARIABLE } from "../rpc/providers"
import {
  HEADER_KEY,
  HOST,
  KEY,
  KEY_ENV,
  PARTIAL_REPLY,
  QUERY_KEY,
  SHORT_TIMEOUT_MS,
  postRoute,
  service,
  serviceOver,
  shown,
} from "./client.fixtures"
import type { FetchLike } from "./transport"

type Sent = { url: string; method: string | undefined; headers: Record<string, string>; body: unknown }

/** A fetch that records what it was given and answers `reply`. */
function recording(reply: () => Response | Promise<Response>): { fetch: FetchLike; sent: Sent[] } {
  const sent: Sent[] = []
  const fetch: FetchLike = (url, init) => {
    sent.push({ url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)), body: init.body })
    return Promise.resolve(reply())
  }
  return { fetch, sent }
}

describe("HttpService postJson requests", () => {
  test("sends the body as JSON text with the JSON headers, to the base and path, and returns the parsed reply", async () => {
    const { fetch, sent } = recording(() => Response.json({ ok: [1, 2] }))
    const reply = await serviceOver(fetch).postJson("/info", { type: "perpDexs", nested: { list: [1, null, "x"] } })

    expect(reply).toEqual({ ok: [1, 2] })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe(`https://${HOST}/server/info`)
    expect(sent[0]?.method).toBe("POST")
    expect(sent[0]?.headers["content-type"]).toBe("application/json")
    expect(sent[0]?.headers.accept).toBe("application/json")
    expect(sent[0]?.body).toBe('{"type":"perpDexs","nested":{"list":[1,null,"x"]}}')
  })

  test("a key whose variable is set goes in its header, or in the query, and a keyless call sends none", async () => {
    const header = recording(() => Response.json({}))
    await serviceOver(header.fetch, HEADER_KEY, KEY_ENV).postJson("p", {})
    expect(header.sent[0]?.headers["x-cg-demo-api-key"]).toBe(KEY)

    const query = recording(() => Response.json({}))
    await serviceOver(query.fetch, QUERY_KEY, { [ETHERSCAN_KEY_VARIABLE]: KEY }).postJson("p", {})
    expect(new URL(query.sent[0]?.url ?? "").searchParams.get("apikey")).toBe(KEY)

    const keyless = recording(() => Response.json({}))
    await serviceOver(keyless.fetch, HEADER_KEY).postJson("p", {})
    expect(keyless.sent[0]?.headers["x-cg-demo-api-key"]).toBeUndefined()
  })

  test("a route of the fake answers the POST, and a GET to it is the fake's 404", async () => {
    const { http, requests } = service(postRoute("/server/p", { json: { hit: true } }))

    expect(await http.postJson("/p", {})).toEqual({ hit: true })
    expect(requests[0]?.method).toBe("POST")
    const error = await toolError(http.getJson("/p"))
    expect(error.message).toBe("Sourcify answered HTTP 404.")
  })
})

describe("HttpService postJson replies", () => {
  test("a reply of JSON null is null, not an error", async () => {
    const { http } = service(postRoute("/server/p", { status: 200, body: "null" }))

    expect(await http.postJson("/p", {})).toBeNull()
  })

  test("a status in answers has its body read, and any other non-2xx is upstream_error", async () => {
    const { http } = service(postRoute("/server/p", { status: 500, body: null }))

    expect(await http.postJson("/p", {}, { answers: [500] })).toBeNull()
    const error = await toolError(http.postJson("/p", {}))
    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Sourcify answered HTTP 500.")
    expect((await toolError(http.postJson("/p", {}, { answers: [422] }))).message).toBe("Sourcify answered HTTP 500.")
  })

  test("a body that is not JSON is upstream_error naming the service", async () => {
    for (const body of ["<html>hi</html>", ""]) {
      const { http } = service(postRoute("/server/p", { status: 200, body }))
      const error = await toolError(http.postJson("/p", {}))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Sourcify answered something that is not JSON.")
    }
  })

  test("the key is masked in every string and key of the reply, and in an error", async () => {
    const reply = { note: `key ${KEY}`, [KEY]: [`https://h/?k=${encodeURIComponent(KEY)}`] }
    const { http } = service(postRoute("/server/p", { json: reply }), HEADER_KEY, KEY_ENV)
    const text = JSON.stringify(await http.postJson("/p", {}))

    expect(text).toContain(MASK)
    expect(text).not.toContain(KEY)
    expect(text).not.toContain(encodeURIComponent(KEY))
  })

  test("429 is rate_limited with the wait, and no failure shows the key, the host or the path", async () => {
    const limited = service(postRoute("/server/p", { status: 429, headers: { "retry-after": "7" } }), HEADER_KEY)
    const error = await toolError(limited.http.postJson("/p", {}))
    expect(error.code).toBe("rate_limited")
    expect(error.details).toEqual({ retry_after_s: 7 })
    expect(error.message).toBe(
      `Sourcify is rate limiting calls (retry after 7 s). Set ${COINGECKO_KEY_VARIABLE} to use an API key.`,
    )

    for (const answer of [{ status: 429 }, { status: 401 }, { status: 500, body: KEY }]) {
      const { http } = service(postRoute("/server/secret/path", answer), HEADER_KEY, KEY_ENV)
      const failure = await toolError(http.postJson("/secret/path", {}))
      for (const leaked of [KEY, encodeURIComponent(KEY), HOST, "secret/path", "https://"]) {
        expect(shown(failure)).not.toContain(leaked)
      }
    }
  })

  test("a redirect is upstream_error and is never followed", async () => {
    const answer = { status: 307, headers: { location: "https://elsewhere.example/" } }
    const { http, requests } = service(postRoute("/server/p", answer))
    const error = await toolError(http.postJson("/p", {}, { answers: [307] }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Sourcify answered with a redirect, which is not followed.")
    expect(requests).toHaveLength(1)
  })
})

describe("HttpService postJson time limit and cancellation", () => {
  const stalled = () => Promise.resolve(new Response(stallingBody(PARTIAL_REPLY)))

  test("a reply that never comes, and a body that stops streaming, end in upstream_error at the limit", async () => {
    const { http } = service(postRoute("/server/p", "timeout"), undefined, {}, { timeoutMs: SHORT_TIMEOUT_MS })
    const halted = serviceOver(stalled, undefined, {}, { timeoutMs: SHORT_TIMEOUT_MS })

    for (const pending of [http.postJson("/p", {}), halted.postJson("/p", {})]) {
      const error = await toolError(pending)
      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Sourcify did not answer within 0.02 s.")
    }
  })

  test("the caller's abort rejects with an AbortError, and an abort before the call sends nothing", async () => {
    const controller = new AbortController()
    const { http } = service(postRoute("/server/p", NEVER), undefined, {}, { signal: controller.signal })
    const pending = rejection(http.postJson("/p", {}))
    controller.abort()
    const error = await pending
    expect(error).not.toBeInstanceOf(ToolError)
    expect(isAbortError(error)).toBe(true)

    const aborted = service(postRoute("/server/p", { json: {} }), undefined, {}, { signal: AbortSignal.abort() })
    expect(isAbortError(await rejection(aborted.http.postJson("/p", {})))).toBe(true)
    expect(aborted.requests).toHaveLength(0)
  })
})
