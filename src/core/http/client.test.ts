import { describe, expect, test } from "bun:test"
import { ToolError } from "../errors"
import { toolError } from "../rpc/client.fixtures"
import { COINGECKO_KEY_VARIABLE, ETHERSCAN_KEY_VARIABLE } from "../rpc/providers"
import { HttpService } from "./client"
import { HEADER_KEY, HOST, KEY, KEY_ENV, QUERY_KEY, route, service, serviceOver } from "./client.fixtures"
import { combineFetch, fakeHttp } from "./testing"
import type { FetchLike } from "./transport"

describe("HttpService requests", () => {
  test("a keyless call is a GET for JSON at the base and path, with the query minus undefined values", async () => {
    const { http, requests } = service(route("/server/v2/contract/1", { json: { match: "exact_match" } }))
    const reply = await http.getJson("/v2/contract/1", { query: { fields: "abi", skip: undefined } })

    expect(reply).toEqual({ match: "exact_match" })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.method).toBe("GET")
    expect(requests[0]?.path).toBe("/server/v2/contract/1")
    expect(requests[0]?.query).toEqual({ fields: "abi" })
    expect(requests[0]?.headers.accept).toBe("application/json")
  })

  test("a key whose variable is set goes in the header it names", async () => {
    const { http, requests } = service(route("/server/p", { json: {} }), HEADER_KEY, KEY_ENV)
    await http.getJson("p")

    expect(requests[0]?.headers["x-cg-demo-api-key"]).toBe(KEY)
    expect(requests[0]?.query).toEqual({})
  })

  test("a key whose variable is set goes in the query parameter it names, beside the caller's", async () => {
    const env = { [ETHERSCAN_KEY_VARIABLE]: KEY }
    const { http, requests } = service(route("/server/p", { json: {} }), QUERY_KEY, env)
    await http.getJson("/p", { query: { module: "contract" } })

    expect(requests[0]?.query).toEqual({ module: "contract", apikey: KEY })
    expect(requests[0]?.headers["x-cg-demo-api-key"]).toBeUndefined()
  })

  test("an unset or blank variable sends no key", async () => {
    for (const env of [{}, { [ETHERSCAN_KEY_VARIABLE]: "  " }]) {
      const { http, requests } = service(route("/server/p", { json: {} }), QUERY_KEY, env)
      await http.getJson("/p")

      expect(requests[0]?.query).toEqual({})
    }
  })

  test("a key that names neither a header nor a query parameter is refused at construction", () => {
    const target = { name: "Sourcify", base: `https://${HOST}`, key: { variable: ETHERSCAN_KEY_VARIABLE } }

    expect(() => new HttpService(target)).toThrow(ToolError)
  })

  test("combineFetch sends a request to the fetch of its host, else to the fallback", async () => {
    const { fetch: sourcify } = fakeHttp(route("/server/p", { json: { from: "sourcify" } }))
    const fallback: FetchLike = () => Promise.resolve(Response.json({ from: "fallback" }))
    const fetch = combineFetch({ [HOST]: sourcify }, fallback)

    expect(await serviceOver(fetch).getJson("/p")).toEqual({ from: "sourcify" })
    const other = new HttpService({ name: "Other", base: "https://other.example" }, { fetch, env: {} })
    expect(await other.getJson("/p")).toEqual({ from: "fallback" })
  })
})

describe("HttpService statuses", () => {
  test("a status in absent answers null, any other non-2xx is upstream_error naming the service", async () => {
    const { http } = service(route("/server/p", { status: 404, body: "<html>nope</html>" }))

    expect(await http.getJson("/p", { absent: [404] })).toBeNull()
    const error = await toolError(http.getJson("/p"))
    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Sourcify answered HTTP 404.")
    const unlisted = await toolError(http.getJson("/p", { absent: [410] }))
    expect(unlisted.message).toBe("Sourcify answered HTTP 404.")
  })

  test("an unknown route is the fake's 404, which only absent turns into null", async () => {
    const { http } = service({})

    expect(await http.getJson("/missing", { absent: [404] })).toBeNull()
  })

  test("429 without a key is rate_limited with the wait and a hint to set the variable", async () => {
    const { http } = service(route("/server/p", { status: 429, headers: { "retry-after": "7" } }), HEADER_KEY)
    const error = await toolError(http.getJson("/p"))

    expect(error.code).toBe("rate_limited")
    expect(error.details).toEqual({ retry_after_s: 7 })
    expect(error.message).toBe(
      `Sourcify is rate limiting calls (retry after 7 s). Set ${COINGECKO_KEY_VARIABLE} to use an API key.`,
    )
  })

  test("429 with a key carries no hint, and without a usable Retry-After no wait", async () => {
    const answer = { status: 429, headers: { "retry-after": "soon" } }
    const { http } = service(route("/server/p", answer), HEADER_KEY, KEY_ENV)
    const error = await toolError(http.getJson("/p"))

    expect(error.code).toBe("rate_limited")
    expect(error.details).toBeUndefined()
    expect(error.message).toBe("Sourcify is rate limiting calls.")
  })

  test("a service with no key variable has no hint either", async () => {
    const { http } = service(route("/server/p", { status: 429 }))

    expect((await toolError(http.getJson("/p"))).message).toBe("Sourcify is rate limiting calls.")
  })

  test("401 and 403 with a key mean the key is refused; without one they are upstream_error", async () => {
    for (const status of [401, 403]) {
      const keyed = service(route("/server/p", { status }), HEADER_KEY, KEY_ENV)
      const refused = await toolError(keyed.http.getJson("/p"))
      expect(refused.code).toBe("unauthenticated")
      expect(refused.message).toBe(`Sourcify refused the key in ${COINGECKO_KEY_VARIABLE}.`)

      const keyless = service(route("/server/p", { status }), HEADER_KEY)
      const error = await toolError(keyless.http.getJson("/p"))
      expect(error.code).toBe("upstream_error")
      expect(error.message).toBe(`Sourcify answered HTTP ${status}.`)
    }
  })

  test("a redirect is upstream_error and is never followed", async () => {
    const answer = { status: 302, headers: { location: "https://elsewhere.example/" } }
    const env = { [ETHERSCAN_KEY_VARIABLE]: KEY }
    const { http, requests } = service(route("/server/p", answer), QUERY_KEY, env)
    const error = await toolError(http.getJson("/p", { absent: [302] }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Sourcify answered with a redirect, which is not followed.")
    expect(requests).toHaveLength(1)
  })
})
