import { abortError } from "../exec"
import { untilAborted } from "../rpc/testing"
import type { FetchLike } from "./transport"

const NOT_FOUND = 404

/** A call the fake received: the URL as sent (a key in a query is there for a test to see), split, with lowercased header names. */
export type FakeHttpRequest = {
  method: string
  url: string
  host: string
  path: string
  query: Record<string, string>
  headers: Record<string, string>
}

/** What the fake answers: JSON with status 200, a raw response (a string `body` is sent as it is, anything else as JSON), or never. */
export type FakeHttpAnswer =
  { json: unknown } | { status: number; body?: unknown; headers?: Record<string, string> } | "timeout"

/** An answer, or a function that makes one from the URL and the request. */
export type FakeHttpHandler =
  FakeHttpAnswer | ((url: URL, request: FakeHttpRequest) => FakeHttpAnswer | Promise<FakeHttpAnswer>)

/** The key of a route: `GET sourcify.dev/server/v2/contract/1/0xabc`, the method, the host and the path without the query. */
export function routeKey(method: string, host: string, path: string): string {
  return `${method.toUpperCase()} ${host}${path}`
}

function toRequest(url: string, init: RequestInit): FakeHttpRequest {
  const parsed = new URL(url)
  return {
    method: (init.method ?? "GET").toUpperCase(),
    url,
    host: parsed.host,
    path: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams.entries()),
    headers: Object.fromEntries(new Headers(init.headers).entries()),
  }
}

export function toResponse(answer: Exclude<FakeHttpAnswer, "timeout">): Response {
  if ("json" in answer) return Response.json(answer.json)
  const { status, body, headers } = answer
  const isText = typeof body === "string"
  const payload = body === undefined ? null : isText ? body : JSON.stringify(body)
  return new Response(payload, {
    status,
    headers: { ...(payload !== null && !isText ? { "content-type": "application/json" } : {}), ...headers },
  })
}

/**
 * A stand-in for REST services, for tests: answers by method, host and path (`routeKey`), records every
 * request, honors `init.signal` also while a handler is pending or an answer is `"timeout"`, and answers 404 to
 * an unknown route.
 */
export function fakeHttp(routes: Record<string, FakeHttpHandler>): { fetch: FetchLike; requests: FakeHttpRequest[] } {
  const requests: FakeHttpRequest[] = []
  const fetch: FetchLike = async (url, init) => {
    const request = toRequest(url, init)
    requests.push(request)
    const key = routeKey(request.method, request.host, request.path)
    const handler = Object.hasOwn(routes, key) ? routes[key] : undefined
    const answer: FakeHttpAnswer =
      handler === undefined
        ? { status: NOT_FOUND }
        : typeof handler === "function"
          ? await untilAborted(Promise.resolve(handler(new URL(url), request)), init.signal)
          : handler
    if (answer === "timeout") {
      return untilAborted(new Promise<Response>(() => {}), init.signal)
    }
    if (init.signal?.aborted) throw abortError(init.signal)
    return toResponse(answer)
  }
  return { fetch, requests }
}

/** One `fetch` for several fakes: a request to a host of `byHost` goes to its fetch, any other to `fallback`. */
export function combineFetch(byHost: Readonly<Record<string, FetchLike>>, fallback: FetchLike): FetchLike {
  return (url, init) => {
    const host = new URL(url).host
    const target = Object.hasOwn(byHost, host) ? byHost[host] : undefined
    return (target ?? fallback)(url, init)
  }
}
