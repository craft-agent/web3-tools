import { describe, expect, test } from "bun:test"
import { isAbortError } from "../errors"
import { MASK } from "../rpc/mask"
import { rejection, toolError } from "../rpc/client.fixtures"
import { HEADER_KEY, KEY, KEY_ENV, SHORT_TIMEOUT_MS, postRoute, service, shown } from "./client.fixtures"
import type { JsonReply } from "./client"

const ERRORS = [400, 404, 422, 429, 500, 503]

async function replyTo(answer: Parameters<typeof postRoute>[1], answers = ERRORS): Promise<JsonReply> {
  const { http } = service(postRoute("/server/p", answer))
  return http.postJsonReply("/p", {}, { answers })
}

describe("HttpService postJsonReply", () => {
  test("a 2xx gives its status and its body as JSON, masked, and null as null", async () => {
    const reply = { note: `key ${KEY}` }
    const masked = service(postRoute("/server/p", { json: reply }), HEADER_KEY, KEY_ENV)
    const read = await masked.http.postJsonReply("/p", {})
    expect(read).toMatchObject({ ok: true, status: 200 })
    expect(JSON.stringify(read)).toContain(MASK)
    expect(JSON.stringify(read)).not.toContain(KEY)

    expect(await replyTo({ status: 200, body: "null" })).toEqual({ ok: true, status: 200, json: null })
    expect(await replyTo({ status: 204 })).toMatchObject({ ok: true, status: 204, json: undefined })
  })

  test("a 2xx whose body is not JSON has no json and is not an error", async () => {
    expect(await replyTo({ status: 200, body: "<html>hi</html>" })).toEqual({ ok: true, status: 200, json: undefined })
  })

  test.each(ERRORS)("a %i in answers is given with its status, whatever its body", async (status) => {
    for (const body of [undefined, "not json", { error: "x" }]) {
      const reply = await replyTo({ status, ...(body === undefined ? {} : { body }) })
      expect(reply).toMatchObject({ ok: false, status })
    }
  })

  test("a refusal is the error the status is: 429 rate_limited with the wait, any other upstream_error", async () => {
    const limited = await replyTo({ status: 429, headers: { "retry-after": "7" } })
    expect(limited.ok === false && limited.refusal).toMatchObject({
      code: "rate_limited",
      details: { retry_after_s: 7 },
      message: "Sourcify is rate limiting calls (retry after 7 s).",
    })
    const unprocessable = await replyTo({ status: 422, body: "Failed to deserialize" })
    expect(unprocessable.ok === false && unprocessable.refusal).toMatchObject({
      code: "upstream_error",
      message: "Sourcify answered HTTP 422.",
    })
  })

  test("a status not in answers, a redirect and a failed call throw as postJson does", async () => {
    const { http } = service(postRoute("/server/p", { status: 500, body: null }))
    expect((await toolError(http.postJsonReply("/p", {}, { answers: [422] }))).message).toBe(
      "Sourcify answered HTTP 500.",
    )
    expect((await toolError(http.postJsonReply("/p", {}))).message).toBe("Sourcify answered HTTP 500.")

    const redirect = service(
      postRoute("/server/p", { status: 307, headers: { location: "https://elsewhere.example/" } }),
    )
    const error = await toolError(redirect.http.postJsonReply("/p", {}, { answers: [307] }))
    expect(error.message).toBe("Sourcify answered with a redirect, which is not followed.")

    const slow = service(postRoute("/server/p", "timeout"), undefined, {}, { timeoutMs: SHORT_TIMEOUT_MS })
    expect((await toolError(slow.http.postJsonReply("/p", {}))).message).toBe("Sourcify did not answer within 0.02 s.")
  })

  test("a refusal shows neither the key, the host nor the path", async () => {
    const { http } = service(postRoute("/server/secret/path", { status: 500, body: KEY }), HEADER_KEY, KEY_ENV)
    const reply = await http.postJsonReply("/secret/path", {}, { answers: [500] })
    expect(reply.ok).toBe(false)
    const failure = reply.ok ? undefined : reply.refusal
    for (const leaked of [KEY, encodeURIComponent(KEY), "sourcify.example", "secret/path", "https://"]) {
      expect(failure ? shown(failure) : "").not.toContain(leaked)
    }
  })

  test("an abort rejects with an AbortError", async () => {
    const aborted = service(postRoute("/server/p", { json: {} }), undefined, {}, { signal: AbortSignal.abort() })
    expect(isAbortError(await rejection(aborted.http.postJsonReply("/p", {})))).toBe(true)
    expect(aborted.requests).toHaveLength(0)
  })
})
