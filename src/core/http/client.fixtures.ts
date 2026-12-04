import type { ToolError } from "../errors"
import { COINGECKO_KEY_VARIABLE, ETHERSCAN_KEY_VARIABLE, type Env } from "../rpc/providers"
import { HttpService, type HttpServiceTarget } from "./client"
import { fakeHttp, routeKey, type FakeHttpHandler } from "./testing"
import type { FetchLike } from "./transport"

export const HOST = "sourcify.example"
export const KEY = "cg-0123456789/abc+def"
export const KEY_ENV: Env = { [COINGECKO_KEY_VARIABLE]: KEY }
export const SHORT_TIMEOUT_MS = 20
export const BODY_LIMIT = 1024
export const PARTIAL_REPLY = '{"verified":'

export const QUERY_KEY: HttpServiceTarget["key"] = { variable: ETHERSCAN_KEY_VARIABLE, query: "apikey" }
export const HEADER_KEY: HttpServiceTarget["key"] = { variable: COINGECKO_KEY_VARIABLE, header: "x-cg-demo-api-key" }

/** The options of a call that the fixtures pass on to the service. */
export type ServiceOptions = { signal?: AbortSignal; timeoutMs?: number; maxBytes?: number }

/** One route of the fake `Sourcify` host: a GET of `path`. */
export function route(path: string, handler: FakeHttpHandler): Record<string, FakeHttpHandler> {
  return { [routeKey("GET", HOST, path)]: handler }
}

/** One route of the fake `Sourcify` host: a POST to `path`. */
export function postRoute(path: string, handler: FakeHttpHandler): Record<string, FakeHttpHandler> {
  return { [routeKey("POST", HOST, path)]: handler }
}

/** `Sourcify` at `/server` on the fake host answering `routes`. */
export function service(
  routes: Record<string, FakeHttpHandler>,
  key?: HttpServiceTarget["key"],
  env: Env = {},
  options: ServiceOptions = {},
) {
  const { fetch, requests } = fakeHttp(routes)
  const target: HttpServiceTarget = { name: "Sourcify", base: `https://${HOST}/server/`, ...(key ? { key } : {}) }
  return { http: new HttpService(target, { fetch, env, ...options }), requests }
}

/** `Sourcify` at `/server` on the fake host, reached through `fetch`. */
export function serviceOver(
  fetch: FetchLike,
  key?: HttpServiceTarget["key"],
  env: Env = {},
  options: ServiceOptions = {},
): HttpService {
  const target: HttpServiceTarget = { name: "Sourcify", base: `https://${HOST}/server`, ...(key ? { key } : {}) }
  return new HttpService(target, { fetch, env, ...options })
}

/** Everything an error shows an entry point: its message, details, JSON and cause. */
export function shown(error: ToolError): string {
  return [error.message, JSON.stringify(error.details ?? null), JSON.stringify(error), String(error.cause)].join("\n")
}
