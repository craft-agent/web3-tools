import { describe, expect, test } from "bun:test"
import { ToolError, isAbortError } from "../errors"
import { NEVER, rejection, stallingBody, toolError } from "../rpc/client.fixtures"
import { PARTIAL_REPLY, SHORT_TIMEOUT_MS, route, service, serviceOver } from "./client.fixtures"

const stalled = () => Promise.resolve(new Response(stallingBody(PARTIAL_REPLY)))

describe("HttpService cancellation", () => {
  test("the caller's abort during the call rejects with an AbortError, not a ToolError", async () => {
    const controller = new AbortController()
    const { http } = service(route("/server/p", NEVER), undefined, {}, { signal: controller.signal })
    const pending = rejection(http.getJson("/p"))
    controller.abort()
    const error = await pending

    expect(error).not.toBeInstanceOf(ToolError)
    expect(isAbortError(error)).toBe(true)
  })

  test("a signal that was aborted already rejects with an AbortError and sends nothing", async () => {
    const { http, requests } = service(route("/server/p", { json: {} }), undefined, {}, { signal: AbortSignal.abort() })
    const error = await rejection(http.getJson("/p"))

    expect(isAbortError(error)).toBe(true)
    expect(requests).toHaveLength(0)
  })

  test("the caller's abort while the body streams is an AbortError", async () => {
    const controller = new AbortController()
    const http = serviceOver(stalled, undefined, {}, { signal: controller.signal })
    const pending = rejection(http.getJson("/p"))
    setTimeout(() => controller.abort(), SHORT_TIMEOUT_MS)

    expect(isAbortError(await pending)).toBe(true)
  })
})

describe("HttpService time limit", () => {
  test("a reply that never comes, and a body that stops streaming, end in upstream_error at the limit", async () => {
    const { http } = service(route("/server/p", "timeout"), undefined, {}, { timeoutMs: SHORT_TIMEOUT_MS })
    const halted = serviceOver(stalled, undefined, {}, { timeoutMs: SHORT_TIMEOUT_MS })

    for (const pending of [http.getJson("/p"), halted.getJson("/p")]) {
      const error = await toolError(pending)
      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe("Sourcify did not answer within 0.02 s.")
    }
  })

  test("a call that answers in time is not cut by a timer left running", async () => {
    const { http } = service(route("/server/p", { json: { ok: true } }), undefined, {}, { timeoutMs: SHORT_TIMEOUT_MS })

    expect(await http.getJson("/p")).toEqual({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, SHORT_TIMEOUT_MS * 2))
    expect(await http.getJson("/p")).toEqual({ ok: true })
  })
})
