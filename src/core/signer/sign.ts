import { bytesToHex } from "@noble/curves/utils.js"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { prepareEvmTransaction } from "../evm/transaction"
import type { EvmTransactionRequest } from "../evm/transaction"
import type { ToolRuntime } from "../runtime"
import { checkRecovered, withEvmSecret } from "./sign.secret"
import type { Sender } from "./sign.secret"

export type { EvmTransactionRequest } from "../evm/transaction"
export type { Sender } from "./sign.secret"

/** The `util.inspect` hook of Node and Bun. */
const INSPECT_CUSTOM = Symbol.for("nodejs.util.inspect.custom")

let bytesOf: (signed: SignedEvmTransaction) => Uint8Array

/**
 * A signed transaction. Its bytes live in a private field and never reach a
 * string: `JSON.stringify` gives `{ hash, from }`, `String`, a template and
 * `util.inspect` the hash alone.
 */
export class SignedEvmTransaction {
  /** `0x` and the 64 lower case hex digits of the Keccak-256 of the signed bytes. */
  readonly hash: string
  /** The EIP-55 address of the account that signed. */
  readonly from: string
  readonly #bytes: Uint8Array

  /** Takes the signed transaction's bytes over without copying them. */
  constructor(bytes: Uint8Array, from: string) {
    this.hash = `0x${bytesToHex(keccak_256(bytes))}`
    this.from = from
    this.#bytes = bytes
  }

  static {
    bytesOf = (signed) => signed.#bytes
  }

  toJSON(): { hash: string; from: string } {
    return { hash: this.hash, from: this.from }
  }

  toString(): string {
    return this.hash
  }

  [INSPECT_CUSTOM](): string {
    return this.toString()
  }
}

/**
 * The signed transaction as `0x` and hex, for the request body of the
 * broadcast (`eth_sendRawTransaction`).
 *
 * Only the module that broadcasts may call it, and the string must go nowhere
 * but that request body: not a result, an error, a log, a command line or a
 * file. It is not re-exported from `src/core/index.ts`.
 */
export function rawTransactionHex(signed: SignedEvmTransaction): string {
  return `0x${bytesToHex(bytesOf(signed))}`
}

/**
 * Signs `request` as `sender`: wallet `label`, account `index` of a seed
 * phrase (0 when `null`) or its lone EVM key. The address is derived again
 * from the key and must be `sender.address`, else the call fails as `stale`
 * and signs nothing; a key of another family, or an account other than #0 of a
 * lone key, is `invalid_argument`, as is a request that cannot be signed (the
 * request is checked before the key is read).
 *
 * Signatures are hedged: the library mixes fresh randomness into the nonce
 * (RFC 6979 plus extra entropy), so two signatures of one request differ and
 * so do their hashes. The hash is that of the bytes returned.
 *
 * Every copy of the secret is zeroed after. The library reads the secret from
 * the bytes and keeps none; the number noble derives from it inside is out of
 * reach to zero. An error raised while the key is held other than a refusal is
 * replaced by a fixed message.
 */
export async function signEvmTransaction(
  sender: Sender,
  request: EvmTransactionRequest,
  runtime: ToolRuntime,
  stateDir: string,
): Promise<SignedEvmTransaction> {
  const unsigned = prepareEvmTransaction(request)
  return withEvmSecret(sender, runtime, stateDir, (secret, address) => {
    const signed = unsigned.signBy(secret)
    checkRecovered(sender, signed.recoverSender().address, address)
    return new SignedEvmTransaction(signed.toBytes(), address)
  })
}
