import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { MASK } from "../rpc/mask"
import { ETHERSCAN_KEY_VARIABLE } from "../rpc/providers"
import {
  BODY_LIMIT,
  HEADER_KEY,
  HOST,
  KEY,
  KEY_ENV,
  QUERY_KEY,
  route,
  service,
  serviceOver,
  shown,
} from "./client.fixtures"

describe("HttpService replies", () => {
  test("a body that is not JSON, or is JSON null, is upstream_error", async () => {
    for (const body of ["<html>hi</html>", "", "null"]) {
      const { http } = service(route("/server/p", { status: 200, body }))
      const error = await toolError(http.getJson("/p"))

      expect(error.code).toBe("upstream_error")
      expect(error.message).toMatch(/^Sourcify answered (something that is not JSON|an empty JSON reply)\.$/)
    }
  })

  test("the key is masked, in its encoded form too, in every string and key of the reply", async () => {
    const reply = { note: `key ${KEY}`, [KEY]: [`https://h/?k=${encodeURIComponent(KEY)}`] }
    const { http } = service(route("/server/p", { json: reply }), HEADER_KEY, KEY_ENV)
    const text = JSON.stringify(await http.getJson("/p"))

    expect(text).toContain(MASK)
    expect(text).not.toContain(KEY)
    expect(text).not.toContain(encodeURIComponent(KEY))
  })

  test("a body over the limit by Content-Length is refused unread", async () => {
    const body = JSON.stringify({ ok: true })
    const answer = { status: 200, body, headers: { "content-length": "5000" } }
    const { http } = service(route("/server/p", answer), undefined, {}, { maxBytes: BODY_LIMIT })
    const error = await toolError(http.getJson("/p"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Sourcify answered with more than 1 KiB.")
  })

  test("a body that streams past the limit is cancelled once it is over", async () => {
    let cancelled = false
    const chunk = new TextEncoder().encode("x".repeat(600))
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(chunk),
      cancel: () => void (cancelled = true),
    })
    const http = serviceOver(() => Promise.resolve(new Response(body)), undefined, {}, { maxBytes: BODY_LIMIT })
    const error = await toolError(http.getJson("/p"))

    expect(error.message).toBe("Sourcify answered with more than 1 KiB.")
    expect(cancelled).toBe(true)
  })
})

describe("HttpService leaks", () => {
  test("a network error that holds the URL and key says only the service and the error's name", async () => {
    const reason = `request to https://${HOST}/server/secret/path?apikey=${encodeURIComponent(KEY)} failed ${KEY}`
    const env = { [ETHERSCAN_KEY_VARIABLE]: KEY }
    const http = serviceOver(() => Promise.reject(new TypeError(reason)), QUERY_KEY, env)
    const error = await toolError(http.getJson("/secret/path"))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Sourcify could not be reached (TypeError).")
    expect(error.cause).toBeUndefined()
    for (const leaked of [KEY, encodeURIComponent(KEY), HOST, "secret/path"]) expect(shown(error)).not.toContain(leaked)
  })

  test("no failure shows the key, a URL or a path", async () => {
    const env = { ...KEY_ENV, [ETHERSCAN_KEY_VARIABLE]: KEY }
    const answers = [{ status: 429, headers: { "retry-after": "3" } }, { status: 401 }, { status: 500, body: KEY }]
    for (const answer of answers) {
      const { http } = service(route("/server/secret/path", answer), QUERY_KEY, env)
      const error = await toolError(http.getJson("/secret/path"))

      for (const leaked of [KEY, encodeURIComponent(KEY), HOST, "secret/path", "https://"]) {
        expect(shown(error)).not.toContain(leaked)
      }
    }
  })
})
