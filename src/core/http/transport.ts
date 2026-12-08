import { ToolError, type ErrorCode, type ErrorDetails } from "../errors"
import { abortError } from "../exec"
import { maskSecrets } from "../rpc/mask"

/** The `fetch` the transport calls through; tests pass a fake. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** How one HTTP call is bounded; every field is optional. */
export type TransportOptions = {
  /** Defaults to `globalThis.fetch`, read at call time. */
  readonly fetch?: FetchLike
  /** Cancels the call; the call then rejects with an `AbortError`. */
  readonly signal?: AbortSignal
  /** Defaults to `DEFAULT_TIMEOUT_MS`. */
  readonly timeoutMs?: number
  /** The most a reply body may hold, in bytes; defaults to `DEFAULT_MAX_BYTES`. */
  readonly maxBytes?: number
}

/** Who answers and what its messages may carry. */
export type TransportTarget = {
  /** How a message names who answers (`Base (Alchemy)`, `Sourcify`); never a URL. */
  readonly label: string
  /** Key values that no message, reply or detail may carry. */
  readonly secrets: readonly string[]
  /** The variable whose key this target accepts; absent when none does. */
  readonly keyVariable?: string
  /** Whether the call carries a key: a refused key is then `unauthenticated`, a rate limit carries no hint. */
  readonly keyInUse: boolean
  /** What the hint to set the variable calls the key (`a provider key`). */
  readonly keyName: string
}

/** One request; its URL may carry a key and is never shown. */
export type TransportRequest = {
  readonly url: string
  readonly method: "GET" | "POST"
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
  /** Statuses besides 2xx that are the server's answer, not a failure: `read` gets their body. */
  readonly answers?: readonly number[]
}

/** How long one call may wait for the server, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 30_000

/** The most a reply body may hold, in bytes. */
export const DEFAULT_MAX_BYTES = 16 * 1024 * 1024

const MS_PER_SECOND = 1000
const BYTES_PER_KIB = 1024
const BYTES_PER_MIB = BYTES_PER_KIB * BYTES_PER_KIB
const HTTP_OK_MIN = 200
const HTTP_REDIRECT_MIN = 300
const HTTP_REDIRECT_MAX = 399

/** The status of a server that will not take the request as it is. */
export const HTTP_BAD_REQUEST = 400

const HTTP_UNAUTHENTICATED = 401

/** The status of a server that knows who asks and will not serve the request. */
export const HTTP_FORBIDDEN = 403

const HTTP_RATE_LIMITED = 429
const OPAQUE_REDIRECT = "opaqueredirect"
const DIGITS_PATTERN = /^\d+$/

/** Whether `status` is a 2xx: the server took the request and answered. */
export function isSuccessStatus(status: number): boolean {
  return status >= HTTP_OK_MIN && status < HTTP_REDIRECT_MIN
}

function ignore(): void {}

function isRedirect(response: Response): boolean {
  const { status } = response
  const isRedirectStatus = status >= HTTP_REDIRECT_MIN && status <= HTTP_REDIRECT_MAX
  return isRedirectStatus || status === 0 || response.type === OPAQUE_REDIRECT
}

function discard(response: Response): Promise<void> | undefined {
  return response.body?.cancel().catch(ignore)
}

function describeBytes(bytes: number): string {
  if (bytes >= BYTES_PER_MIB) return `${Number((bytes / BYTES_PER_MIB).toFixed(2))} MiB`
  if (bytes >= BYTES_PER_KIB) return `${Number((bytes / BYTES_PER_KIB).toFixed(2))} KiB`
  return `${bytes} bytes`
}

/**
 * The one way a tool reaches an HTTP server: no redirect followed (it would carry a key elsewhere), a time limit
 * combined with the caller's signal, a body read up to a byte cap, failures mapped to the error codes, and every
 * message masked. What the server's body means is the caller's, through `send`'s `read`.
 */
export class Transport {
  readonly #target: TransportTarget
  readonly #options: TransportOptions

  constructor(target: TransportTarget, options: TransportOptions = {}) {
    this.#target = target
    this.#options = options
  }

  /** A `ToolError` whose message has the target's secrets masked. */
  error(code: ErrorCode, message: string, details?: ErrorDetails): ToolError {
    return new ToolError(code, maskSecrets(message, this.#target.secrets), details && { details })
  }

  /** `rate_limited`, with the wait from a `Retry-After` of digits and, where no key is in use, the hint to set one. */
  rateLimited(retryAfter: string | null): ToolError {
    const { label, keyVariable, keyInUse, keyName } = this.#target
    const wait = retryAfter?.trim()
    const seconds = wait && DIGITS_PATTERN.test(wait) ? Number(wait) : Number.NaN
    const hasWait = Number.isSafeInteger(seconds)
    const hint = !keyInUse && keyVariable ? ` Set ${keyVariable} to use ${keyName}.` : ""
    return this.error(
      "rate_limited",
      `${label} is rate limiting calls${hasWait ? ` (retry after ${seconds} s)` : ""}.${hint}`,
      hasWait ? { retry_after_s: seconds } : undefined,
    )
  }

  /**
   * The error a reply with the failing status `status` is: `rate_limited` for a 429 (with the wait from its
   * `Retry-After`), `unauthenticated` for a refused key, else `upstream_error` naming the status.
   */
  statusError(status: number, retryAfter: string | null): ToolError {
    const { label, keyVariable, keyInUse } = this.#target
    if (status === HTTP_RATE_LIMITED) return this.rateLimited(retryAfter)
    const isRefusedKey = status === HTTP_UNAUTHENTICATED || status === HTTP_FORBIDDEN
    if (isRefusedKey && keyInUse) {
      return this.error("unauthenticated", `${label} refused the key in ${keyVariable ?? "its variable"}.`)
    }
    return this.error("upstream_error", `${label} answered HTTP ${status}.`)
  }

  /**
   * Sends `request` and returns what `read` makes of the body, the reply's headers and its status. A failure
   * throws a `ToolError`, whatever `read` throws as one included; a cancellation throws an `AbortError`.
   */
  async send<T>(request: TransportRequest, read: (text: string, headers: Headers, status: number) => T): Promise<T> {
    const callerSignal = this.#options.signal
    if (callerSignal?.aborted) throw abortError(callerSignal)
    const timeoutMs = this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), timeoutMs)
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout.signal]) : timeout.signal
    try {
      const send = this.#options.fetch ?? globalThis.fetch
      const response = await send(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        redirect: "manual",
        signal,
      })
      await this.#refuseStatus(response, request.answers ?? [])
      const text = await this.#readBody(response, signal)
      return read(text, response.headers, response.status)
    } catch (error) {
      if (callerSignal?.aborted) throw abortError(callerSignal)
      if (error instanceof ToolError) throw error
      const { label } = this.#target
      if (timeout.signal.aborted) {
        throw this.error("upstream_error", `${label} did not answer within ${timeoutMs / MS_PER_SECOND} s.`)
      }
      const reason = error instanceof Error ? error.name : "Error"
      throw this.error("upstream_error", `${label} could not be reached (${reason}).`)
    } finally {
      clearTimeout(timer)
    }
  }

  async #refuseStatus(response: Response, answers: readonly number[]): Promise<void> {
    const { status } = response
    if (isRedirect(response)) {
      await discard(response)
      throw this.error("upstream_error", `${this.#target.label} answered with a redirect, which is not followed.`)
    }
    if (isSuccessStatus(status) || answers.includes(status)) return
    await discard(response)
    throw this.statusError(status, response.headers.get("retry-after"))
  }

  #tooLarge(maxBytes: number): ToolError {
    return this.error("upstream_error", `${this.#target.label} answered with more than ${describeBytes(maxBytes)}.`)
  }

  async #readBody(response: Response, signal: AbortSignal): Promise<string> {
    const maxBytes = this.#options.maxBytes ?? DEFAULT_MAX_BYTES
    const declared = response.headers.get("content-length")?.trim()
    if (declared && DIGITS_PATTERN.test(declared) && Number(declared) > maxBytes) {
      await discard(response)
      throw this.#tooLarge(maxBytes)
    }
    if (!response.body) return ""
    const reader = response.body.getReader()
    const cancel = () => void reader.cancel().catch(ignore)
    signal.addEventListener("abort", cancel, { once: true })
    try {
      if (signal.aborted) cancel()
      const decoder = new TextDecoder()
      let text = ""
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (signal.aborted) throw abortError(signal)
        if (done) return text + decoder.decode()
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(ignore)
          throw this.#tooLarge(maxBytes)
        }
        text += decoder.decode(value, { stream: true })
      }
    } finally {
      signal.removeEventListener("abort", cancel)
    }
  }
}
