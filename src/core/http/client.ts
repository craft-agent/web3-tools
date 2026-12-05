import { ToolError, type JsonValue } from "../errors"
import { maskDeep } from "../rpc/mask"
import type { ClientOptions } from "../rpc/client"
import { keyFrom, providerSecrets } from "../rpc/providers"
import { isSuccessStatus, Transport } from "./transport"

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

/** What one `postJson` call adds to the service's address. */
export type PostJsonOptions = {
  /** Statuses besides 2xx that are the service's answer: their body is read as a success's. */
  readonly answers?: readonly number[]
}

/**
 * What `postJsonReply` returns for a status the caller asked to see: a 2xx with its body as JSON (every string masked;
 * `undefined` when the body is not JSON), or any other status with the error that status is.
 */
export type JsonReply =
  | { readonly ok: true; readonly status: number; readonly json: unknown }
  | { readonly ok: false; readonly status: number; readonly refusal: ToolError }

/** One request as `#send` builds it: a `body`, when there is one, is already JSON text. */
type Call = {
  readonly method: "GET" | "POST"
  readonly path: string
  readonly query?: GetJsonOptions["query"]
  readonly body?: string
  readonly answers: readonly number[]
}

/** What came back, with the transport and the secrets that made the call, for a reader to fail and mask with. */
type Reply = {
  readonly text: string
  readonly status: number
  readonly headers: Headers
  readonly transport: Transport
  readonly secrets: readonly string[]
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
    const absent = options.absent ?? []
    return this.#send({ method: "GET", path, query: options.query, answers: absent }, (reply) => {
      if (absent.includes(reply.status)) return null
      const parsed = this.#parse(reply)
      if (parsed === null)
        throw reply.transport.error("upstream_error", `${this.#target.name} answered an empty JSON reply.`)
      return maskDeep(parsed, reply.secrets)
    })
  }

  /**
   * POSTs `body` as JSON to `path` and returns the JSON the service answered, every string masked; `null` when it
   * answered the JSON `null`, which some services use for a name they do not know. A status in `answers` besides 2xx
   * has its body read as a success's. A failure throws a `ToolError` naming the service, a cancellation an
   * `AbortError`.
   */
  async postJson(path: string, body: JsonValue, options: PostJsonOptions = {}): Promise<unknown> {
    const request = { method: "POST", path, body: JSON.stringify(body), answers: options.answers ?? [] } as const
    return this.#send(request, (reply) => maskDeep(this.#parse(reply), reply.secrets))
  }

  /**
   * POSTs `body` as JSON to `path` and returns the status the service answered with, which `postJson` hides: a 2xx
   * with its body as JSON, or a status in `answers` with the error it is. Any other failure (a status not in
   * `answers`, a redirect, a time out, a body too large, a network failure) throws a `ToolError` naming the service,
   * a cancellation an `AbortError`. The body of a status that is not 2xx is never read as JSON.
   */
  async postJsonReply(path: string, body: JsonValue, options: PostJsonOptions = {}): Promise<JsonReply> {
    const request = { method: "POST", path, body: JSON.stringify(body), answers: options.answers ?? [] } as const
    return this.#send(request, (reply): JsonReply => {
      const { status } = reply
      if (isSuccessStatus(status)) return { ok: true, status, json: this.#tryParse(reply) }
      return { ok: false, status, refusal: reply.transport.statusError(status, reply.headers.get("retry-after")) }
    })
  }

  #tryParse(reply: Reply): unknown {
    try {
      return maskDeep(JSON.parse(reply.text), reply.secrets)
    } catch {
      return undefined
    }
  }

  #parse(reply: Reply): unknown {
    try {
      return JSON.parse(reply.text)
    } catch {
      throw reply.transport.error("upstream_error", `${this.#target.name} answered something that is not JSON.`)
    }
  }

  async #send<T>(call: Call, read: (reply: Reply) => T): Promise<T> {
    const { name, base, key, headers } = this.#target
    const env = this.#options.env ?? process.env
    const secrets = providerSecrets(env)
    const keyValue = key && keyFrom(env, key.variable)
    const query = new URLSearchParams()
    for (const [parameter, value] of Object.entries(call.query ?? {})) {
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
      url: `${base.replace(TRAILING_SLASHES, "")}${call.path.startsWith("/") ? "" : "/"}${call.path}${search}`,
      method: call.method,
      headers: {
        accept: "application/json",
        ...(call.body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
        ...(key?.header !== undefined && keyValue !== undefined ? { [key.header]: keyValue } : {}),
      },
      ...(call.body === undefined ? {} : { body: call.body }),
      answers: call.answers,
    } as const
    return transport.send(request, (text, responseHeaders, status) =>
      read({ text, status, headers: responseHeaders, transport, secrets }),
    )
  }
}
