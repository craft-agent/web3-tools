import type { z } from "zod"
import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { ToolError, type JsonValue } from "../errors"
import { HttpService } from "../http/client"
import type { ClientOptions, RpcDeps } from "../rpc/client"

/** What a tool factory passes to reach the venue; tests inject all of it, the clock too. */
export type VenueDeps = RpcDeps & {
  /** The time now in milliseconds, which a window is read against; defaults to `Date.now`, read at call time. */
  readonly now?: () => number
}

/** The path every read of the venue is posted to. */
const INFO_PATH = "/info"

/** One request of the venue's info endpoint: its `type` and the fields that type takes. */
export type InfoRequest = { readonly type: string } & Record<string, JsonValue>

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

  constructor(network: HyperliquidNetwork, options: ClientOptions & Pick<VenueDeps, "now"> = {}) {
    this.network = network
    this.#http = new HttpService({ name: network.name, base: network.api }, options)
    this.#clock = options.now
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

  /** The error for an answer that does not fit what the read needs: it names the network and `what`, never the answer. */
  unexpected(what: string): ToolError {
    return new ToolError("upstream_error", `${this.network.name} answered an unexpected ${what}.`)
  }
}
