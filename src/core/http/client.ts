import { ToolError } from "../errors"
import { maskDeep } from "../rpc/mask"
import type { ClientOptions } from "../rpc/client"
import { keyFrom, providerSecrets } from "../rpc/providers"
import { Transport } from "./transport"

/** The service a client reaches: how messages name it, where it lives and how it takes a key. */
export type HttpServiceTarget = {
  /** How a message names the service (`Sourcify`); a URL is never shown. */
  readonly name: string
  /** The URL every path is appended to, without a trailing `/`. */
  readonly base: string
  /** The optional key: the variable it is read from, and the header or query parameter that carries it. */
  readonly key?: { readonly variable: string; readonly header?: string; readonly query?: string }
  /** Headers sent with every call. */
  readonly headers?: Readonly<Record<string, string>>
}

/** What one `getJson` call adds to the service's address. */
export type GetJsonOptions = {
  /** Query parameters; a value that is `undefined` is left out. */
  readonly query?: Readonly<Record<string, string | undefined>>
  /** Statuses that mean "there is none" and answer `null`, such as a 404 for an unverified contract. */
  readonly absent?: readonly number[]
}

const TRAILING_SLASHES = /\/+$/

/**
 * The one way a tool reaches a REST service: the safeguards of the RPC client (no redirect, a time limit, a byte
 * cap, masked keys, failures mapped to the error codes) with the service named in every message and its URL never.
 * A key is sent only when its variable is set; the service then answers as it does without one.
 */
export class HttpService {
  readonly #target: HttpServiceTarget
  readonly #options: ClientOptions

  constructor(target: HttpServiceTarget, options: ClientOptions = {}) {
    if (target.key && target.key.header === undefined && target.key.query === undefined) {
      throw new ToolError("internal_error", `The key of ${target.name} names no header and no query parameter.`)
    }
    this.#target = target
    this.#options = options
  }

  /**
   * GETs `path` and returns the JSON the service answered, every string masked; `null` for a status in `absent`.
   * A failure throws a `ToolError` naming the service, a cancellation an `AbortError`.
   */
  async getJson(path: string, options: GetJsonOptions = {}): Promise<unknown> {
    const { name, base, key, headers } = this.#target
    const env = this.#options.env ?? process.env
    const secrets = providerSecrets(env)
    const keyValue = key && keyFrom(env, key.variable)
    const absent = options.absent ?? []
    const query = new URLSearchParams()
    for (const [parameter, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) query.set(parameter, value)
    }
    if (key?.query !== undefined && keyValue !== undefined) query.set(key.query, keyValue)
    const search = query.size > 0 ? `?${query}` : ""
    const transport = new Transport(
      {
        label: name,
        secrets,
        ...(key ? { keyVariable: key.variable } : {}),
        keyInUse: keyValue !== undefined,
        keyName: "an API key",
      },
      this.#options,
    )
    const request = {
      url: `${base.replace(TRAILING_SLASHES, "")}${path.startsWith("/") ? "" : "/"}${path}${search}`,
      method: "GET",
      headers: {
        accept: "application/json",
        ...headers,
        ...(key?.header !== undefined && keyValue !== undefined ? { [key.header]: keyValue } : {}),
      },
      answers: absent,
    } as const
    return transport.send(request, (text, _headers, status) => {
      if (absent.includes(status)) return null
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw transport.error("upstream_error", `${name} answered something that is not JSON.`)
      }
      if (parsed === null) throw transport.error("upstream_error", `${name} answered an empty JSON reply.`)
      return maskDeep(parsed, secrets)
    })
  }
}
