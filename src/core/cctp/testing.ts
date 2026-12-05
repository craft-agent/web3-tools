import { HYPEREVM } from "../chains/hyperevm"
import { word, WORD_BYTES } from "../evm/abi"
import { selectorOf } from "../evm/testing.contracts"
import type { FetchLike } from "../rpc/client"
import { fakeRpc, type FakeRpcAnswer, type FakeRpcRequest } from "../rpc/testing"

/** The fee a fake HyperEVM gives for a withdrawal unless a test sets another: 0.1 USDC in its smallest unit. */
export const FAKE_WITHDRAWAL_FEE = 100_000n

/** The fee a fake HyperEVM gives for opening an account unless a test sets another: 1 USDC in the 8 decimals the wallet gives it in. */
export const FAKE_OPENING_FEE = 100_000_000n

/** The data a call to `newCoreAccountFee()` starts with, from its signature. */
const OPENING_FEE_CALL = `0x${selectorOf("newCoreAccountFee()")}`

/**
 * A stand-in for HyperEVM's JSON-RPC on both networks, which answers the CoreDepositWallet's
 * `calculateCrossChainWithdrawalFee` with a fee a test sets for each destination domain, and its `newCoreAccountFee`
 * with the opening fee a test sets, or fails as a test says, and records every request. `route` puts it in front of
 * another `fetch`, so one `fetch` reaches HyperEVM and the venue.
 */
export class FakeHyperEvm {
  /** What a domain without a fee of its own costs. */
  fee = FAKE_WITHDRAWAL_FEE
  /** What opening an account costs, in the 8 decimals the CoreDepositWallet gives it in. */
  openingFee = FAKE_OPENING_FEE
  /** What every call answers instead of the fee, when a test sets it. */
  failure: FakeRpcAnswer | undefined
  readonly requests: FakeRpcRequest[]
  readonly #fees = new Map<number, bigint>()
  readonly #fetch: FetchLike

  constructor() {
    const rpc = fakeRpc({ eth_call: (request) => this.failure ?? { result: `0x${word(this.#answerOf(request))}` } })
    this.requests = rpc.requests
    this.#fetch = rpc.fetch
  }

  /** Sets the fee for the CCTP domain `domain`. */
  setFee(domain: number, fee: bigint): this {
    this.#fees.set(domain, fee)
    return this
  }

  #answerOf({ params }: FakeRpcRequest): bigint {
    const [call] = params as [{ data: string }]
    if (call.data === OPENING_FEE_CALL) return this.openingFee
    const domain = Number(BigInt(`0x${call.data.slice(-2 * WORD_BYTES)}`))
    return this.#fees.get(domain) ?? this.fee
  }

  /** A `fetch` that answers the requests for HyperEVM's endpoints and gives every other to `next`. */
  route(next: FetchLike): FetchLike {
    const endpoints = Object.values(HYPEREVM).map((evm) => evm.rpc)
    return (url, init) => (endpoints.includes(url) ? this.#fetch(url, init) : next(url, init))
  }
}
