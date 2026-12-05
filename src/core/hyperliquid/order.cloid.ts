import { keccak_256 } from "@noble/hashes/sha3.js"
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js"
import type { L1Action, OrderLeg } from "./action"

/** The kind of the ledger row an order action leaves. */
export const ORDER_LEDGER_KIND = "order"

/** What the ids of an action's orders are hashed with first, so that no other use of the hash gives the same id. */
const CLOID_DOMAIN = "hyperliquid client order id"

/** How many bytes of the hash a client order id keeps: the venue's ids are 128 bits. */
const CLOID_BYTES = 16

const NONCE_BYTES = 8

/** An order action: the one kind that carries client order ids. */
export type OrderAction = Extract<L1Action, { type: "order" }>

/**
 * The client order id of the `index`-th order of the action `sender` signed with `nonce`: `0x` and the first 16 bytes
 * of the keccak256 of a fixed phrase, the sender's 20 bytes, the nonce as 8 bytes big-endian and the index as one
 * byte. Both ends of an order derive it, so a ledger row (sender and nonce) is enough to find the orders at the venue.
 */
export function cloidOf(sender: string, nonce: number | bigint, index: number): string {
  const nonceBytes = hexToBytes(
    BigInt(nonce)
      .toString(16)
      .padStart(NONCE_BYTES * 2, "0"),
  )
  const preimage = concatBytes(
    new TextEncoder().encode(CLOID_DOMAIN),
    hexToBytes(sender.replace(/^0x/, "").toLowerCase()),
    nonceBytes,
    Uint8Array.of(index),
  )
  return `0x${bytesToHex(keccak_256(preimage).subarray(0, CLOID_BYTES))}`
}

/** `action` with the client order id of each of its orders that `sender` and `nonce` give. */
export function withCloids(action: OrderAction, sender: string, nonce: number | bigint): OrderAction {
  return {
    ...action,
    orders: action.orders.map((order, index) => ({ ...order, cloid: cloidOf(sender, nonce, index) })),
  }
}

/** `action` as the approval holds it: an order action without the client order ids, which come with the nonce. */
export function withoutCloids(action: L1Action): L1Action {
  if (action.type !== "order") return action
  return {
    ...action,
    orders: action.orders.map((order): OrderLeg => {
      const { cloid: _cloid, ...rest } = order
      return rest
    }),
  }
}
