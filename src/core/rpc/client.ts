import type { SolanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, Transport, type FetchLike, type TransportOptions } from "../http/transport"
import { isPlainObject, maskDeep, maskSecrets } from "./mask"
import {
  ALCHEMY_KEY_VARIABLE,
  HELIUS_KEY_VARIABLE,
  evmEndpoint,
  providerLabel,
  providerSecrets,
  saysNetworkOff,
  solanaEndpoint,
  type Endpoint,
  type Env,
  type EvmEndpointChain,
  type Provider,
} from "./providers"

export type { FetchLike }

/** What a tool factory passes to reach a chain; tests inject both. */
export type RpcDeps = {
  /** Defaults to `globalThis.fetch`, read at call time. */
  readonly fetch?: FetchLike
  /** Where provider keys are read from; defaults to `process.env`, read at call time. */
  readonly env?: Env
}

export type ClientOptions = RpcDeps & TransportOptions

const MAX_REFUSAL_CHARS = 300
const RATE_LIMIT_CODES: ReadonlySet<number> = new Set([-32016, 429])

/** On Solana -32016 is "Minimum context slot has not been reached", a node behind the slot asked for, not a rate limit. */
const SOLANA_RATE_LIMIT_CODES: ReadonlySet<number> = new Set([429])
const RATE_LIMIT_MESSAGE = /rate limit|too many requests|exceeded .*capacity/i

/** A JSON-RPC error the node answered with; `rpc` holds its code, message and data, masked. */
export class RpcRefusal extends ToolError {
  readonly rpc: { readonly code: number; readonly message: string; readonly data?: unknown }
  /** The failing HTTP status the error came with; `undefined` when it came with a 2xx. */
  readonly httpStatus: number | undefined

  constructor(message: string, rpc: RpcRefusal["rpc"], httpStatus?: number) {
    super("upstream_error", message, { details: { rpc_code: rpc.code } })
    this.rpc = rpc
    this.httpStatus = httpStatus
  }
}

type RpcReply = Record<string, unknown>

function parseReply(text: string): RpcReply | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isPlainObject(parsed)) return undefined
  const hasError = parsed.error !== undefined && parsed.error !== null
  return hasError || "result" in parsed ? parsed : undefined
}

/** The one way a tool reaches a node: the endpoint of the chain table, no redirect, a time limit, mapped failures and masked text. */
export class JsonRpcClient {
  readonly provider: Provider
  readonly #name: string
  readonly #endpoint: Endpoint
  readonly #transport: Transport
  readonly #secrets: string[]
  readonly #rateLimitCodes: ReadonlySet<number>
  readonly #keyVariable: string | undefined
  #nextId = 1

  constructor(
    target: {
      readonly name: string
      readonly endpoint: Endpoint
      /** The variable whose key would send this chain to a provider; absent when no provider serves it. */
      readonly keyVariable?: string
      /** The JSON-RPC codes that mean a rate limit on this family; the EVM codes when absent. */
      readonly rateLimitCodes?: ReadonlySet<number>
    },
    options: ClientOptions = {},
  ) {
    this.#name = target.name
    this.#endpoint = target.endpoint
    this.#rateLimitCodes = target.rateLimitCodes ?? RATE_LIMIT_CODES
    this.#keyVariable = target.keyVariable
    this.provider = target.endpoint.provider
    this.#secrets = providerSecrets(options.env)
    this.#transport = new Transport(
      {
        label: this.#label(),
        secrets: this.#secrets,
        ...(target.keyVariable === undefined ? {} : { keyVariable: target.keyVariable }),
        keyInUse: this.provider !== "public",
        keyName: "a provider key",
      },
      options,
    )
  }

  /** The chain's name, for the messages of those who read through this client. */
  get name(): string {
    return this.#name
  }

  /**
   * Calls one JSON-RPC method and returns its `result`, every string masked. A failure throws a `ToolError`
   * (an error the node answered with is an `RpcRefusal`, under HTTP 200 or 400); a cancellation throws an `AbortError`.
   */
  async call<T = unknown>(method: string, params?: readonly unknown[] | Readonly<Record<string, unknown>>): Promise<T> {
    const id = this.#nextId++
    const request = {
      url: this.#endpoint.url,
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...this.#endpoint.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? [] }),
      answers: [HTTP_BAD_REQUEST, HTTP_FORBIDDEN],
    } as const
    return this.#transport.send(request, (text, headers, status) => {
      if (status === HTTP_FORBIDDEN) throw this.#forbidden(text, headers)
      if (status === HTTP_BAD_REQUEST) throw this.#badRequest(text, id, method, headers)
      return this.#unwrap<T>(text, id, method, headers)
    })
  }

  /**
   * The error a 403 is. A provider that took the key and has this chain's network turned off for the key's app says
   * so in its body: that is `forbidden`, and its message names the fix and nothing of the body, which links to the
   * app. Any other 403 is what the transport makes of the status.
   */
  #forbidden(text: string, headers: Headers): ToolError {
    const failure = parseReply(text)?.error
    const said = isPlainObject(failure) && typeof failure.message === "string" ? failure.message : ""
    if (!saysNetworkOff(this.provider, said)) {
      return this.#transport.statusError(HTTP_FORBIDDEN, headers.get("retry-after"))
    }
    const provider = providerLabel(this.provider)
    return this.#transport.error(
      "forbidden",
      `${provider} took the key in ${this.#keyVariable ?? "its variable"}, and the key's app has ${this.#name} turned off. Turn ${this.#name} on in that app's network settings at ${provider}.`,
      { reason: "network_off" },
    )
  }

  #label(): string {
    return `${this.#name} (${providerLabel(this.provider)})`
  }

  #notAReply(): ToolError {
    return this.#transport.error("upstream_error", `${this.#label()} answered something that is not a JSON-RPC reply.`)
  }

  #unwrap<T>(text: string, id: number, method: string, headers: Headers): T {
    const reply = parseReply(text)
    if (!reply || reply.id !== id) throw this.#notAReply()
    const failure = reply.error
    if (failure === undefined || failure === null) return maskDeep(reply.result as T, this.#secrets)
    if (!isPlainObject(failure)) throw this.#notAReply()
    throw this.#failure(failure, method, headers)
  }

  /**
   * The error a 400 is. A gateway that refuses a request answers HTTP 400 with the node's JSON-RPC error for the
   * request's id: that is the same failure as under a 200. Any other body is what the transport makes of the status.
   */
  #badRequest(text: string, id: number, method: string, headers: Headers): ToolError {
    const reply = parseReply(text)
    const failure = reply?.id === id ? reply.error : undefined
    if (!isPlainObject(failure)) return this.#transport.statusError(HTTP_BAD_REQUEST, headers.get("retry-after"))
    return this.#failure(failure, method, headers, HTTP_BAD_REQUEST)
  }

  /** The error a JSON-RPC `failure` is: a rate limit, else an `RpcRefusal` carrying the HTTP `status` it came with. */
  #failure(failure: Record<string, unknown>, method: string, headers: Headers, status?: number): ToolError {
    const code = typeof failure.code === "number" && Number.isFinite(failure.code) ? failure.code : 0
    const message = maskSecrets(typeof failure.message === "string" ? failure.message : "", this.#secrets)
    if (this.#rateLimitCodes.has(code) || RATE_LIMIT_MESSAGE.test(message))
      return this.#transport.rateLimited(headers.get("retry-after"))
    const reason = message ? `: ${message.slice(0, MAX_REFUSAL_CHARS)}` : "."
    return new RpcRefusal(
      maskSecrets(`${this.#label()} refused ${method}${reason}`, this.#secrets),
      {
        code,
        message,
        ...(failure.data === undefined ? {} : { data: maskDeep(failure.data, this.#secrets) }),
      },
      status,
    )
  }
}

/** A client for an EVM chain, through Alchemy when `ALCHEMY_API_KEY` is set and serves it, else the public endpoint. */
export function evmClient(chain: EvmEndpointChain, options: ClientOptions = {}): JsonRpcClient {
  return new JsonRpcClient(
    {
      name: chain.name,
      endpoint: evmEndpoint(chain, options.env),
      ...(chain.alchemy === undefined ? {} : { keyVariable: ALCHEMY_KEY_VARIABLE }),
    },
    options,
  )
}

/** A client for a Solana cluster, through Helius when `HELIUS_API_KEY` is set, else the public endpoint. */
export function solanaClient(chain: SolanaChain, options: ClientOptions = {}): JsonRpcClient {
  return new JsonRpcClient(
    {
      name: chain.name,
      endpoint: solanaEndpoint(chain, options.env),
      keyVariable: HELIUS_KEY_VARIABLE,
      rateLimitCodes: SOLANA_RATE_LIMIT_CODES,
    },
    options,
  )
}
