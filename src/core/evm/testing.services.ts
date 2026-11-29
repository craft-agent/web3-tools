import {
  combineFetch,
  fakeHttp,
  routeKey,
  type FakeHttpAnswer,
  type FakeHttpHandler,
  type FakeHttpRequest,
} from "../http/testing"
import type { FetchLike } from "../http/transport"
import { COINGECKO_HOST, FakeCoinGecko } from "../prices/testing"
import { parseEvmAddress } from "./address"

const SOURCIFY_HOST = "sourcify.dev"
const ETHERSCAN_HOST = "api.etherscan.io"
const SIGNATURES_HOST = "api.4byte.sourcify.dev"

/** A failure a fake service answers: an HTTP status, or no answer at all. */
export type ServiceFailure = number | "timeout"

function failureAnswer(failure: ServiceFailure): FakeHttpAnswer {
  return failure === "timeout" ? "timeout" : { status: failure }
}

function contractRoute(chainId: number, address: string): string {
  return routeKey("GET", SOURCIFY_HOST, `/server/v2/contract/${chainId}/${parseEvmAddress(address)}`)
}

/** A contract the fake Sourcify holds as verified, in the shape Sourcify's v2 answers it. */
export type FakeSourcifyContract = {
  abi: unknown[]
  match?: "match" | "exact_match"
  name?: string
  compilerVersion?: string
  proxy?: { type: string | null; implementations: string[] }
  storageLayout?: unknown
  userdoc?: unknown
  devdoc?: unknown
  deployment?: { deployer: string; transactionHash: string; blockNumber: string }
}

/** A stand-in for Sourcify's server: answers 404 for a contract it does not hold, as the real one does. */
export class FakeSourcify {
  readonly fetch: FetchLike
  readonly requests: FakeHttpRequest[]
  readonly #routes: Record<string, FakeHttpHandler> = {}

  constructor() {
    const http = fakeHttp(this.#routes)
    this.fetch = http.fetch
    this.requests = http.requests
  }

  /** Makes the contract at `address` on chain `chainId` verified. */
  add(chainId: number, address: string, contract: FakeSourcifyContract): this {
    const { abi, match, name, compilerVersion, proxy, storageLayout, userdoc, devdoc, deployment } = contract
    const compilation = {
      language: "Solidity",
      compiler: "solc",
      compilerVersion: compilerVersion ?? "0.8.24+commit.e11b9ed9",
      name: name ?? "Token",
    }
    const body = {
      match: match ?? "match",
      creationMatch: match ?? "match",
      runtimeMatch: match ?? "match",
      chainId: String(chainId),
      address,
      abi,
      compilation,
      proxyResolution: {
        isProxy: proxy !== undefined,
        proxyType: proxy?.type ?? null,
        implementations: (proxy?.implementations ?? []).map((implementation) => ({ address: implementation })),
      },
      storageLayout: storageLayout ?? null,
      ...(userdoc === undefined ? {} : { userdoc }),
      ...(devdoc === undefined ? {} : { devdoc }),
      ...(deployment === undefined ? {} : { deployment: { transactionIndex: "0", ...deployment } }),
    }
    this.#routes[contractRoute(chainId, address)] = { json: body }
    return this
  }

  /** Makes a lookup of the contract at `address` fail as `failure` says, whether it is verified or not. */
  fail(chainId: number, address: string, failure: ServiceFailure): this {
    this.#routes[contractRoute(chainId, address)] = failureAnswer(failure)
    return this
  }
}

/** A contract the fake Etherscan holds as verified. */
export type FakeEtherscanContract = {
  abi: unknown[]
  name?: string
  compilerVersion?: string
  /** The implementation Etherscan names for a proxy. */
  implementation?: string
}

const NOT_VERIFIED_ENTRY = { SourceCode: "", ABI: "Contract source code not verified", ContractName: "" }

/**
 * A stand-in for Etherscan's V2 API: it answers errors as the real one does, with HTTP 200 and `status` 0
 * (`refusal` is the text it gives), and a contract it does not hold as unverified.
 */
export class FakeEtherscan {
  /** The `apikey` it accepts; any other, and none at all, is refused. Unset, it accepts any. */
  accepts: string | undefined
  /** When set, every call is answered with status 0 and this text: `Max rate limit reached`, `Invalid API Key`, ... */
  refusal: string | undefined
  /** When set, every call fails as this HTTP status, or never answers. */
  failure: ServiceFailure | undefined
  readonly fetch: FetchLike
  readonly requests: FakeHttpRequest[]
  readonly #contracts = new Map<string, FakeEtherscanContract>()

  constructor() {
    const http = fakeHttp({
      [routeKey("GET", ETHERSCAN_HOST, "/v2/api")]: (_url, request) => this.#answer(request.query),
    })
    this.fetch = http.fetch
    this.requests = http.requests
  }

  /** Makes the contract at `address` on chain `chainId` verified. */
  add(chainId: number, address: string, contract: FakeEtherscanContract): this {
    this.#contracts.set(`${chainId}:${address.toLowerCase()}`, contract)
    return this
  }

  #answer(query: Record<string, string>): FakeHttpAnswer {
    if (this.failure !== undefined) return failureAnswer(this.failure)
    const refuse = (text: string): FakeHttpAnswer => ({ json: { status: "0", message: "NOTOK", result: text } })
    if (query.apikey === undefined) return refuse("Missing/Invalid API Key")
    if (this.accepts !== undefined && query.apikey !== this.accepts) return refuse("Invalid API Key (#err2)")
    if (this.refusal !== undefined) return refuse(this.refusal)
    const contract = this.#contracts.get(`${query.chainid}:${(query.address ?? "").toLowerCase()}`)
    if (!contract) return { json: { status: "1", message: "OK", result: [NOT_VERIFIED_ENTRY] } }
    const entry = {
      SourceCode: "contract Token {}",
      ABI: JSON.stringify(contract.abi),
      ContractName: contract.name ?? "Token",
      CompilerVersion: contract.compilerVersion ?? "v0.8.24+commit.e11b9ed9",
      Proxy: contract.implementation === undefined ? "0" : "1",
      Implementation: contract.implementation ?? "",
    }
    return { json: { status: "1", message: "OK", result: [entry] } }
  }
}

/** A name the fake signature database holds for a hash. */
export type FakeSignature = string | { name: string; hasVerifiedContract?: boolean; filtered?: boolean }

/** A stand-in for Sourcify's signature database: functions it does not know answer `null`, events `[]`. */
export class FakeSignatureDatabase {
  /** When set, every call fails as this HTTP status, never answers, or answers something that is no lookup. */
  failure: ServiceFailure | "malformed" | undefined
  readonly fetch: FetchLike
  readonly requests: FakeHttpRequest[]
  readonly #names = new Map<string, FakeSignature[]>()

  constructor() {
    const http = fakeHttp({
      [routeKey("GET", SIGNATURES_HOST, "/signature-database/v1/lookup")]: (_url, request) =>
        this.#answer(request.query),
    })
    this.fetch = http.fetch
    this.requests = http.requests
  }

  /** Gives `names` for the selector (`0x` and 8 hex digits) or the topic (`0x` and 64 hex digits) `hash`. */
  add(hash: string, ...names: FakeSignature[]): this {
    this.#names.set(hash.toLowerCase(), [...(this.#names.get(hash.toLowerCase()) ?? []), ...names])
    return this
  }

  #answer(query: Record<string, string>): FakeHttpAnswer {
    if (this.failure === "malformed") return { json: { ok: true, result: "nothing" } }
    if (this.failure !== undefined) return failureAnswer(this.failure)
    const lookup = (list: string | undefined) => (list ? list.split(",") : []).map((hash) => hash.toLowerCase())
    const entries = (hash: string) =>
      (this.#names.get(hash) ?? []).map((held) => {
        const { name, hasVerifiedContract = true, filtered = false } = typeof held === "string" ? { name: held } : held
        return { name, filtered, hasVerifiedContract }
      })
    const result = {
      function: Object.fromEntries(
        lookup(query.function).map((hash) => [hash, this.#names.has(hash) ? entries(hash) : null]),
      ),
      event: Object.fromEntries(lookup(query.event).map((hash) => [hash, entries(hash)])),
    }
    return { json: { ok: true, result } }
  }
}

/** The four services, as one `fetch` in front of a fake chain's. */
export class FakeServices {
  readonly sourcify = new FakeSourcify()
  readonly etherscan = new FakeEtherscan()
  readonly signatures = new FakeSignatureDatabase()
  readonly coingecko = new FakeCoinGecko()

  /** A `fetch` that sends each service's host to its fake and everything else to `chain`. */
  fetch(chain: FetchLike): FetchLike {
    return combineFetch(
      {
        [SOURCIFY_HOST]: this.sourcify.fetch,
        [ETHERSCAN_HOST]: this.etherscan.fetch,
        [SIGNATURES_HOST]: this.signatures.fetch,
        [COINGECKO_HOST]: this.coingecko.fetch,
      },
      chain,
    )
  }
}
