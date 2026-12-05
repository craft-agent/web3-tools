import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { abortError } from "../exec"
import { toResponse, type FakeHttpAnswer } from "../http/testing"
import type { FetchLike } from "../http/transport"
import { untilAborted } from "../rpc/testing"
import { EXCHANGE_PATH, type FakeExchangeAnswer, type FakeExchangeFault } from "./testing.exchange"
import { INFO_HANDLERS, type FakeInfoHandler } from "./testing.handlers"
import { FAKE_NOW } from "./testing.market"
import { FakeNetworkState } from "./testing.state"

export * from "./testing.account"
export * from "./testing.exchange"
export * from "./testing.exchange.order"
export * from "./testing.fees"
export * from "./testing.figures"
export * from "./testing.fills"
export * from "./testing.handlers"
export * from "./testing.history"
export * from "./testing.market"
export * from "./testing.orders"
export * from "./testing.perp"
export * from "./testing.state"

const NETWORK_BY_HOST: Readonly<Record<string, HyperliquidNetworkKey>> = {
  "api.hyperliquid.xyz": "mainnet",
  "api.hyperliquid-testnet.xyz": "testnet",
}

const INFO_PATH = "/info"
const BAD_REQUEST = 400
const NOT_FOUND = 404
const METHOD_NOT_ALLOWED = 405
const UNPROCESSABLE = 422

/** A request the fake received: where it went, and what it carried. */
export type FakeVenueRequest = {
  /** The network its host belongs to; absent for a host that is none of the venue's. */
  network: HyperliquidNetworkKey | undefined
  method: string
  host: string
  path: string
  /** The body's `type`, or the action's for a post to `/exchange`; absent when there was none. */
  type: string | undefined
  /** The body parsed as JSON, or the text itself when it is not JSON. */
  body: unknown
}

/** An injection: what `type` on `network` answers instead of the handler, once or each time. */
type Injection = { network: HyperliquidNetworkKey; type: string; answer: FakeHttpAnswer; once: boolean }

function text(status: number, body: string): Response {
  return new Response(body, { status })
}

function parseBody(raw: string | undefined): { ok: true; value: unknown } | { ok: false; value: unknown } {
  try {
    return { ok: true, value: JSON.parse(raw ?? "") }
  } catch {
    return { ok: false, value: raw }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The `type` of a request body or of an action; absent when it has none. */
function requestType(value: unknown): string | undefined {
  return isRecord(value) && typeof value.type === "string" ? value.type : undefined
}

/** The `action` of an exchange body. */
function actionOf(body: unknown): unknown {
  return isRecord(body) ? body.action : undefined
}

/**
 * A stand-in for both networks of the venue, for tests, behind one `fetch` (`fake.fetch`): each network has its own
 * state (`fake.mainnet`, `fake.testnet`), so a test can show that a read of one never asks the other. It answers a
 * POST to `/info` by `type` from the handler map (`INFO_HANDLERS`) and, like the venue, 400 to a body that is not
 * JSON, 422 to a body with no `type`, an unknown `type` or a missing field, and whatever a handler gives for an
 * unknown name (`UNKNOWN_NAME`, HTTP 500 with `null`); a POST to `/exchange` is served by the network's
 * `FakeExchange`; any other path or host is 404 and a GET of `/info` or `/exchange` 405. Every request is recorded in
 * `requests`. `now` is its clock.
 */
export class FakeVenue {
  readonly mainnet = new FakeNetworkState()
  readonly testnet = new FakeNetworkState()
  readonly requests: FakeVenueRequest[] = []
  /** The fake's clock in milliseconds, which candles and funding are generated up to; a test sets it and passes it to the tool as `now`. */
  now = FAKE_NOW
  readonly #handlers: Readonly<Record<string, FakeInfoHandler>>
  readonly #injections: Injection[] = []

  constructor(handlers: Readonly<Record<string, FakeInfoHandler>> = INFO_HANDLERS) {
    this.#handlers = handlers
  }

  /**
   * Makes `type` on `network` answer `answer` instead of its handler: a status with a body and headers (`{ status:
   * 429, headers: { "retry-after": "3" } }`), JSON of the wrong shape (`{ json }`) or `"timeout"`. Each time it is
   * asked, or with `once` the next time only. The request is recorded as any other.
   */
  inject(network: HyperliquidNetworkKey, type: string, answer: FakeHttpAnswer, options: { once?: boolean } = {}): this {
    this.#injections.push({ network, type, answer, once: options.once === true })
    return this
  }

  /** Makes the next exchange post on `network`, or each, fail as `fault` says; see {@link FakeExchangeFault}. */
  injectExchange(network: HyperliquidNetworkKey, fault: FakeExchangeFault, options: { once?: boolean } = {}): this {
    ;(network === "mainnet" ? this.mainnet : this.testnet).exchange.inject(fault, options)
    return this
  }

  /** The `fetch` a client is given. */
  readonly fetch: FetchLike = async (url, init) => {
    const parsed = new URL(url)
    const method = (init.method ?? "GET").toUpperCase()
    const network = Object.hasOwn(NETWORK_BY_HOST, parsed.host) ? NETWORK_BY_HOST[parsed.host] : undefined
    const body = parseBody(typeof init.body === "string" ? init.body : undefined)
    const type = requestType(parsed.pathname === EXCHANGE_PATH ? actionOf(body.value) : body.value)
    this.requests.push({ network, method, host: parsed.host, path: parsed.pathname, type, body: body.value })
    const answer = this.#answer(network, parsed.pathname, method, body, type)
    if (answer === "failed") throw new TypeError("fetch failed")
    if (answer === "timeout") return untilAborted(new Promise<Response>(() => {}), init.signal)
    if (init.signal?.aborted) throw abortError(init.signal)
    return answer instanceof Response ? answer : toResponse(answer)
  }

  #answer(
    network: HyperliquidNetworkKey | undefined,
    path: string,
    method: string,
    body: ReturnType<typeof parseBody>,
    type: string | undefined,
  ): FakeExchangeAnswer | Response {
    if (network === undefined || (path !== INFO_PATH && path !== EXCHANGE_PATH)) return text(NOT_FOUND, "Not Found")
    if (method !== "POST") return text(METHOD_NOT_ALLOWED, "Method Not Allowed")
    if (!body.ok) return text(BAD_REQUEST, "Failed to parse the JSON body.")
    if (path === EXCHANGE_PATH) {
      const state = network === "mainnet" ? this.mainnet : this.testnet
      return state.exchange.handle(network, state, body.value, this.now)
    }
    if (!isRecord(body.value) || type === undefined) {
      return text(UNPROCESSABLE, "Failed to deserialize the JSON body into the target type: missing field `type`.")
    }
    const injected = this.#injected(network, type)
    if (injected) return injected
    const handler = Object.hasOwn(this.#handlers, type) ? this.#handlers[type] : undefined
    if (!handler)
      return text(UNPROCESSABLE, "Failed to deserialize the JSON body into the target type: unknown `type`.")
    const missing = handler.required?.find((field) => !Object.hasOwn(body.value as object, field))
    if (missing !== undefined) {
      return text(
        UNPROCESSABLE,
        `Failed to deserialize the JSON body into the target type: missing field \`${missing}\`.`,
      )
    }
    return handler.answer(network === "mainnet" ? this.mainnet : this.testnet, body.value, this.now)
  }

  #injected(network: HyperliquidNetworkKey, type: string): FakeHttpAnswer | undefined {
    const index = this.#injections.findIndex((entry) => entry.network === network && entry.type === type)
    const injection = this.#injections[index]
    if (!injection) return undefined
    if (injection.once) this.#injections.splice(index, 1)
    return injection.answer
  }
}
