import { CCTP_FAST_FINALITY, CCTP_IRIS_API } from "../chains/cctp"
import { abortError } from "../exec"
import { toResponse, type FakeHttpAnswer, type FakeHttpRequest } from "../http/testing"
import type { FetchLike } from "../http/transport"
import { untilAborted } from "../rpc/testing"

const NOT_FOUND = 404

/** The path of a fee quote: `/v2/burn/USDC/fees/<source domain>/<destination domain>`. */
const FEES_PATH = /^\/v2\/burn\/USDC\/fees\/\d+\/\d+$/

/** One row of Circle's fee quote, as the service writes it. */
export type FakeFeeRow = {
  finalityThreshold: number
  /** The rate in basis points; a number, or decimal text. */
  minimumFee: number | string
  /** Whole numbers of USDC's smallest unit. */
  forwardFee: { low: number; med: number; high: number }
}

/** The rows a fake Circle quotes unless a test sets others: a fast transfer at 1 basis point and 0.2 USDC to forward, and a standard one. */
export const FAKE_FEE_ROWS: readonly FakeFeeRow[] = [
  { finalityThreshold: CCTP_FAST_FINALITY, minimumFee: 1, forwardFee: { low: 150_000, med: 200_000, high: 250_000 } },
  { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 100_000, med: 150_000, high: 200_000 } },
]

/**
 * A stand-in for Circle's Iris API on both networks' hosts, which answers a fee quote with the rows a test sets, or
 * fails as a test says, and records every request. `route` puts it in front of another `fetch`.
 */
export class FakeCircle {
  /** What every quote answers: rows, or anything else a test wants Circle to say. */
  rows: unknown = FAKE_FEE_ROWS
  /** What every request answers instead of the rows, when a test sets it. */
  failure: FakeHttpAnswer | undefined
  readonly requests: FakeHttpRequest[] = []
  readonly #hosts = Object.values(CCTP_IRIS_API).map((api) => new URL(api).host)

  /** Sets the rate and the forwarding fee of the fast row, leaving the others as they are. */
  quote(minimumFee: number | string, forwardMed: number): this {
    const fast: FakeFeeRow = {
      finalityThreshold: CCTP_FAST_FINALITY,
      minimumFee,
      forwardFee: { low: forwardMed, med: forwardMed, high: forwardMed },
    }
    this.rows = [fast, ...FAKE_FEE_ROWS.filter((row) => row.finalityThreshold !== fast.finalityThreshold)]
    return this
  }

  /** The `fetch` a client is given. */
  readonly fetch: FetchLike = async (url, init) => {
    const parsed = new URL(url)
    this.requests.push({
      method: (init.method ?? "GET").toUpperCase(),
      url,
      host: parsed.host,
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams.entries()),
      headers: Object.fromEntries(new Headers(init.headers).entries()),
    })
    const answer: FakeHttpAnswer =
      this.failure ?? (FEES_PATH.test(parsed.pathname) ? { json: this.rows } : { status: NOT_FOUND })
    if (answer === "timeout") return untilAborted(new Promise<Response>(() => {}), init.signal)
    if (init.signal?.aborted) throw abortError(init.signal)
    return toResponse(answer)
  }

  /** A `fetch` that answers the requests for Circle's hosts and gives every other to `next`. */
  route(next: FetchLike): FetchLike {
    return (url, init) => (this.#hosts.includes(new URL(url).host) ? this.fetch(url, init) : next(url, init))
  }
}
