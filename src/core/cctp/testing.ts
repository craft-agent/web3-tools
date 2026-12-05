import { HYPEREVM } from "../chains/hyperevm"
import { word, WORD_BYTES } from "../evm/abi"
import type { FetchLike } from "../rpc/client"
import { fakeRpc, type FakeRpcAnswer, type FakeRpcRequest } from "../rpc/testing"

/** The fee a fake HyperEVM gives for a withdrawal unless a test sets another: 0.1 USDC in its smallest unit. */
export const FAKE_WITHDRAWAL_FEE = 100_000n

/**
 * A stand-in for HyperEVM's JSON-RPC on both networks, which answers the CoreDepositWallet's
 * `calculateCrossChainWithdrawalFee` with a fee a test sets for each destination domain, or fails as a test says, and
 * records every request. `route` puts it in front of another `fetch`, so one `fetch` reaches HyperEVM and the venue.
 */
export class FakeHyperEvm {
  /** What a domain without a fee of its own costs. */
  fee = FAKE_WITHDRAWAL_FEE
  /** What every call answers instead of the fee, when a test sets it. */
  failure: FakeRpcAnswer | undefined
  readonly requests: FakeRpcRequest[]
  readonly #fees = new Map<number, bigint>()
  readonly #fetch: FetchLike

  constructor() {
    const rpc = fakeRpc({ eth_call: (request) => this.failure ?? { result: `0x${word(this.#feeOf(request))}` } })
    this.requests = rpc.requests
    this.#fetch = rpc.fetch
  }

  /** Sets the fee for the CCTP domain `domain`. */
  setFee(domain: number, fee: bigint): this {
    this.#fees.set(domain, fee)
    return this
  }

  #feeOf({ params }: FakeRpcRequest): bigint {
    const [call] = params as [{ data: string }]
    const domain = Number(BigInt(`0x${call.data.slice(-2 * WORD_BYTES)}`))
    return this.#fees.get(domain) ?? this.fee
  }

  /** A `fetch` that answers the requests for HyperEVM's endpoints and gives every other to `next`. */
  route(next: FetchLike): FetchLike {
    const endpoints = Object.values(HYPEREVM).map((evm) => evm.rpc)
    return (url, init) => (endpoints.includes(url) ? this.#fetch(url, init) : next(url, init))
  }
}
