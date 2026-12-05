import type { z } from "zod"
import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { ToolError, type JsonValue } from "../errors"
import { abortError } from "../exec"
import { HttpService } from "../http/client"
import type { ClientOptions, RpcDeps } from "../rpc/client"
import { exchangeBodyOf, type SignedVenueAction } from "../signer/sign.hyperliquid"

/** What a tool factory passes to reach the venue; tests inject all of it, the clock too. */
export type VenueDeps = RpcDeps & {
  /** The time now in milliseconds, which a window is read against; defaults to `Date.now`, read at call time. */
  readonly now?: () => number
}

/** The path every read of the venue is posted to. */
const INFO_PATH = "/info"

/** The path a signed action is posted to. */
const EXCHANGE_PATH = "/exchange"

const CLIENT_ERROR_MIN = 400
const SERVER_ERROR_MIN = 500
const SERVER_ERROR_MAX = 599

/** The statuses of an error the post asks the client to hand back with their status, so that a 4xx is told from a 5xx. */
const ERROR_STATUSES = Array.from(
  { length: SERVER_ERROR_MAX - CLIENT_ERROR_MIN + 1 },
  (_, offset) => CLIENT_ERROR_MIN + offset,
)

/** Whether `status` is a 4xx: the venue answered before it processed anything. */
function isClientError(status: number): boolean {
  return status >= CLIENT_ERROR_MIN && status < SERVER_ERROR_MIN
}

/** One request of the venue's info endpoint: its `type` and the fields that type takes. */
export type InfoRequest = { readonly type: string } & Record<string, JsonValue>

/**
 * What came of posting a signed action. `taken` is an answer the venue gave with a status of 2xx and a body that is
 * JSON, as the client masks it. `not_taken` is an HTTP 4xx, which the venue gives before it processes anything: its
 * `error` is the one to throw. `unknown` is everything else (a 5xx, a time out, a failed connection, a body that is
 * not JSON, a cancellation while waiting): the venue may have taken the action.
 */
export type ExchangePost =
  { kind: "taken"; json: unknown } | { kind: "not_taken"; error: ToolError } | { kind: "unknown" }

/**
 * The one way a tool reaches Hyperliquid on one network: a JSON POST through the package's HTTP client, whose answer
 * is checked against the shape the read uses. Every message names the network and never the endpoint. A call is one
 * request and is never retried: the venue budgets requests by weight per IP, and a retry would spend what the next
 * read needs.
 */
export class Venue {
  readonly network: HyperliquidNetwork
  readonly #http: HttpService
  readonly #clock: (() => number) | undefined
  readonly #signal: AbortSignal | undefined

  constructor(network: HyperliquidNetwork, options: ClientOptions & Pick<VenueDeps, "now"> = {}) {
    this.network = network
    this.#http = new HttpService({ name: network.name, base: network.api }, options)
    this.#clock = options.now
    this.#signal = options.signal
  }

  /** The time now in milliseconds, from the injected clock or `Date.now`. */
  now(): number {
    return this.#clock ? this.#clock() : Date.now()
  }

  /**
   * Posts `request` and returns the answer as `schema` reads it; `what` names the answer in the message of one that
   * does not fit (`a list of dexs`). The venue's 400, 422 and 500 are `upstream_error`, since a malformed request is
   * a bug of ours and a 500 is the venue failing, and a 429 is `rate_limited`; a cancellation is an `AbortError`.
   */
  async info<T>(request: InfoRequest, schema: z.ZodType<T>, what: string): Promise<T> {
    const answer = await this.#http.postJson(INFO_PATH, request)
    const parsed = schema.safeParse(answer)
    if (!parsed.success) throw this.unexpected(what)
    return parsed.data
  }

  /** Throws the caller's cancellation when the call is already cancelled, so that nothing is signed or posted after it. */
  throwIfAborted(): void {
    if (this.#signal?.aborted) throw abortError(this.#signal)
  }

  /**
   * Posts a signed action to the exchange, once and never retried, and tells what came of it (see `ExchangePost`);
   * only a cancellation before the request is sent throws, as an `AbortError`. The body goes nowhere but this
   * request: no result and no error holds the signature, and a failure is named by the network alone.
   */
  async exchange(signed: SignedVenueAction): Promise<ExchangePost> {
    this.throwIfAborted()
    try {
      // The body's arrays are read-only for the signer's sake; JSON writes them all the same.
      const body = exchangeBodyOf(signed) as unknown as JsonValue
      const reply = await this.#http.postJsonReply(EXCHANGE_PATH, body, { answers: ERROR_STATUSES })
      if (reply.ok) return reply.json === undefined ? { kind: "unknown" } : { kind: "taken", json: reply.json }
      return isClientError(reply.status) ? { kind: "not_taken", error: reply.refusal } : { kind: "unknown" }
    } catch {
      return { kind: "unknown" }
    }
  }

  /** The error for an answer that does not fit what the read needs: it names the network and `what`, never the answer. */
  unexpected(what: string): ToolError {
    return new ToolError("upstream_error", `${this.network.name} answered an unexpected ${what}.`)
  }
}
