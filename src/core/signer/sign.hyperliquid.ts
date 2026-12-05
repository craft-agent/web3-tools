import { secp256k1 } from "@noble/curves/secp256k1.js"
import type { VenueActionRequest, WireAction } from "../hyperliquid/action"
import { prepareVenueAction } from "../hyperliquid/action.prepare"
import { recoverVenueSigner, venueSignatureOf } from "../hyperliquid/signature"
import type { VenueSignature } from "../hyperliquid/signature"
import type { ToolRuntime } from "../runtime"
import { checkRecovered, withEvmSecret } from "./sign.secret"
import type { Sender } from "./sign.secret"

export type { VenueActionRequest } from "../hyperliquid/action"

/** The body of the venue's exchange request: what the venue is sent for a signed action. */
type ExchangeBody = {
  action: WireAction
  nonce: number
  signature: VenueSignature
  vaultAddress: null
  expiresAfter: number | null
}

/** The `util.inspect` hook of Node and Bun. */
const INSPECT_CUSTOM = Symbol.for("nodejs.util.inspect.custom")

let bodyOf: (signed: SignedVenueAction) => ExchangeBody

/**
 * A signed venue action. Its signature lives in a private field and never
 * reaches a string: `JSON.stringify` gives `{ hash, from }`, `String`, a
 * template and `util.inspect` the hash alone.
 */
export class SignedVenueAction {
  /** `0x` and the 64 lower case hex digits of the EIP-712 digest that was signed: the hash the action is known by. */
  readonly hash: string
  /** The EIP-55 address of the account that signed. */
  readonly from: string
  readonly #body: ExchangeBody

  /** Takes the request's body over without copying it. */
  constructor(body: ExchangeBody, hash: string, from: string) {
    this.hash = hash
    this.from = from
    this.#body = body
  }

  static {
    bodyOf = (signed) => signed.#body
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
 * The body of the venue's exchange request for `signed`: its action, nonce,
 * signature, no vault and its expiry (`null` for an action the user signs).
 *
 * Only the module that posts to the venue may call it, and the object must go
 * nowhere but that request body: not a result, an error, a log, a command line
 * or a file. It is not re-exported from `src/core/index.ts`.
 */
export function exchangeBodyOf(signed: SignedVenueAction): ExchangeBody {
  return bodyOf(signed)
}

/**
 * Signs `request` as `sender`: wallet `label`, account `index` of a seed
 * phrase (0 when `null`) or its lone EVM key. The request is built and checked
 * before the key is read: one that cannot be signed is `invalid_argument`. The
 * address is derived again from the key and must be `sender.address`, else the
 * call fails as `stale` and signs nothing; a key of another family, or an
 * account other than #0 of a lone key, is `invalid_argument`.
 *
 * Only the fixed kinds of `VenueActionRequest` are signed, each from its
 * fields: the signer packs and hashes the action itself, so no caller can have
 * it sign a digest of its own making.
 *
 * Signatures are hedged: fresh randomness is mixed into the nonce (RFC 6979
 * plus extra entropy), so two signatures of one request differ, while the hash
 * is that of the digest and stays the same. The signature is checked to
 * recover `sender`'s address before it is returned.
 *
 * Every copy of the secret is zeroed after. An error raised while the key is
 * held other than a refusal is replaced by a fixed message.
 */
export async function signVenueAction(
  sender: Sender,
  request: VenueActionRequest,
  runtime: ToolRuntime,
  stateDir: string,
): Promise<SignedVenueAction> {
  const prepared = prepareVenueAction(request)
  return withEvmSecret(sender, runtime, stateDir, (secret, address) => {
    const recovered = secp256k1.sign(prepared.digest, secret, {
      prehash: false,
      lowS: true,
      extraEntropy: true,
      format: "recovered",
    })
    const signature = venueSignatureOf(recovered)
    checkRecovered(sender, recoverVenueSigner(prepared.digest, signature), address)
    const body = {
      action: prepared.action,
      nonce: prepared.nonce,
      signature,
      vaultAddress: null,
      expiresAfter: prepared.expiresAfter,
    }
    return new SignedVenueAction(body, prepared.hash, address)
  })
}
