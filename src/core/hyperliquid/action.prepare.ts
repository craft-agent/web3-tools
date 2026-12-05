import { bytesToHex, concatBytes, hexToBytes, numberToBytesBE } from "@noble/curves/utils.js"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { HYPERLIQUID_NETWORK_KEYS, hyperliquidNetwork } from "../chains/hyperliquid"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { isEvmAddress } from "../evm/address"
import { invalid, isL1Action, l1ActionWire, wholeNumber } from "./action"
import type { VenueActionRequest, WireAction } from "./action"
import { userSignedAction } from "./action.user"
import { packMsgpack } from "./msgpack"
import { typedDigest } from "./typed"
import type { TypedField } from "./typed"

/** An action ready to sign: what the venue's request holds, and the 32 bytes the signature is over. */
export type PreparedVenueAction = {
  network: HyperliquidNetworkKey
  /** Whether the account signs it as an L1 action, or as typed data of its own. */
  signed: "l1" | "user"
  /** JSON-safe, its keys in the order the venue hashes them. */
  action: WireAction
  nonce: number
  expiresAfter: number | null
  /** The EIP-712 digest that is signed. */
  digest: Uint8Array
  /** `0x` and the 64 lower case hex digits of `digest`: the hash the action is known by. */
  hash: string
}

/** The EIP-712 domain of an L1 action, whatever the network. */
const L1_DOMAIN = { name: "Exchange", version: "1", chainId: 1337 }

/** The struct an L1 action's hash is signed as; its `source` is `a` on mainnet and `b` on testnet. */
const AGENT_FIELDS: readonly TypedField[] = [
  { name: "source", type: "string" },
  { name: "connectionId", type: "bytes32" },
]

const NONCE_BYTES = 8

function u64(value: number, what: string): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ToolError("internal_error", `An action hash takes a whole number for its ${what}.`)
  }
  return numberToBytesBE(value, NONCE_BYTES)
}

/**
 * The hash of an L1 action as the venue's SDK makes it: the Keccak-256 of the
 * msgpack of `wire`, the nonce as 8 bytes, a byte for whether there is a vault
 * (and its 20 bytes) and, when there is an expiry, `0x00` and `expiresAfter`
 * as 8 bytes. No request can set a vault: it is a parameter so that the SDK's
 * own vault vector can be checked. A nonce or expiry that is not a whole
 * number, or a vault that is not an address, is `internal_error`.
 */
export function l1ActionHash(
  wire: WireAction,
  nonce: number,
  vault: string | null,
  expiresAfter: number | null,
): Uint8Array {
  if (vault !== null && !isEvmAddress(vault)) {
    throw new ToolError("internal_error", "An action hash takes a vault that is an EVM address.")
  }
  return keccak_256(
    concatBytes(
      packMsgpack(wire),
      u64(nonce, "nonce"),
      vault === null ? Uint8Array.of(0) : concatBytes(Uint8Array.of(1), hexToBytes(vault.slice(2))),
      expiresAfter === null ? new Uint8Array(0) : concatBytes(Uint8Array.of(0), u64(expiresAfter, "expiry")),
    ),
  )
}

/** The digest an account signs for the L1 action hash `hash` on `network`. */
export function l1Digest(hash: Uint8Array, network: HyperliquidNetworkKey): Uint8Array {
  return typedDigest({
    domain: L1_DOMAIN,
    primaryType: "Agent",
    fields: AGENT_FIELDS,
    message: { source: hyperliquidNetwork(network).testnet ? "b" : "a", connectionId: `0x${bytesToHex(hash)}` },
  })
}

/** Refuses a request that cannot be signed, as `invalid_argument`: a network that is not in the table, a nonce, an expiry. */
function checkRequest(request: VenueActionRequest): void {
  if (!HYPERLIQUID_NETWORK_KEYS.includes(request.network)) {
    throw invalid(`needs a network that is one of ${HYPERLIQUID_NETWORK_KEYS.join(", ")}.`)
  }
  wholeNumber(request.nonce, "a nonce", 1, Number.MAX_SAFE_INTEGER)
  if (typeof request.action !== "object" || request.action === null) throw invalid("needs an action.")
  if (!isL1Action(request.action)) {
    if (request.expiresAfter !== undefined) throw invalid("is signed by the user and takes no expiry (expiresAfter).")
    return
  }
  if (
    typeof request.expiresAfter !== "number" ||
    !Number.isSafeInteger(request.expiresAfter) ||
    request.expiresAfter <= request.nonce
  ) {
    throw invalid("needs an expiry (expiresAfter) that is a whole number of milliseconds after its nonce.")
  }
}

/**
 * Checks `request` and builds what is signed: the wire action, and the digest
 * over it as the venue's SDK makes it, whether the action is an L1 one or
 * signed as the user's typed data. A request that fails a check (structural
 * only, since the market's rules are the order tools') is `invalid_argument`.
 * No key is involved.
 */
export function prepareVenueAction(request: VenueActionRequest): PreparedVenueAction {
  checkRequest(request)
  const { network, nonce, action } = request
  const expiresAfter = request.expiresAfter ?? null
  if (isL1Action(action)) {
    const wire = l1ActionWire(action)
    const digest = l1Digest(l1ActionHash(wire, nonce, null, expiresAfter), network)
    return { network, signed: "l1", action: wire, nonce, expiresAfter, digest, hash: `0x${bytesToHex(digest)}` }
  }
  const { wire, typed } = userSignedAction(action, nonce, network)
  const digest = typedDigest(typed)
  return { network, signed: "user", action: wire, nonce, expiresAfter, digest, hash: `0x${bytesToHex(digest)}` }
}
