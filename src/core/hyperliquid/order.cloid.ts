import { keccak_256 } from "@noble/hashes/sha3.js"
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js"
import type { L1Action, OrderLeg } from "./action"

/** The kind of the ledger row an order action leaves. */
export const ORDER_LEDGER_KIND = "order"

/** The kind of the ledger row a reduce-only action leaves. */
export const REDUCE_LEDGER_KIND = "reduce"

/** The kind of the ledger row a modify leaves. */
export const MODIFY_LEDGER_KIND = "modify"

/**
 * The kinds of ledger row whose action carries client order ids, so that a row left open can be looked up at the venue
 * by the first of them: the next write of the sender is held while one cannot be told. A cancel's is not among them.
 */
export const CLOID_LEDGER_KINDS: readonly string[] = [ORDER_LEDGER_KIND, REDUCE_LEDGER_KIND, MODIFY_LEDGER_KIND]

/** What the ids of an action's orders are hashed with first, so that no other use of the hash gives the same id. */
const CLOID_DOMAIN = "hyperliquid client order id"

/** How many bytes of the hash a client order id keeps: the venue's ids are 128 bits. */
const CLOID_BYTES = 16

const NONCE_BYTES = 8

/** An order action. */
export type OrderAction = Extract<L1Action, { type: "order" }>

/** A modify of one order, whose new order carries a client order id. */
export type ModifyAction = Extract<L1Action, { type: "batchModify" }>

/** The actions that carry client order ids: an order action's orders, and the new order of a modify. */
export type CloidAction = OrderAction | ModifyAction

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

/** Whether `action` is one that carries client order ids (see {@link CloidAction}). */
export function carriesCloids(action: L1Action): action is CloidAction {
  return action.type === "order" || action.type === "batchModify"
}

/** `action` with the client order id of each of its orders (for a modify, its new order) that `sender` and `nonce` give. */
export function withCloids(action: OrderAction, sender: string, nonce: number | bigint): OrderAction
export function withCloids(action: ModifyAction, sender: string, nonce: number | bigint): ModifyAction
export function withCloids(action: CloidAction, sender: string, nonce: number | bigint): CloidAction
export function withCloids(action: CloidAction, sender: string, nonce: number | bigint): CloidAction {
  if (action.type === "batchModify") {
    return {
      ...action,
      modifies: action.modifies.map((modify, index) => ({
        ...modify,
        order: { ...modify.order, cloid: cloidOf(sender, nonce, index) },
      })),
    }
  }
  return {
    ...action,
    orders: action.orders.map((order, index) => ({ ...order, cloid: cloidOf(sender, nonce, index) })),
  }
}

function withoutCloid(order: OrderLeg): OrderLeg {
  const { cloid: _cloid, ...rest } = order
  return rest
}

/** `action` as the approval holds it: an order action or a modify without the client order ids, which come with the nonce. */
export function withoutCloids(action: L1Action): L1Action {
  if (action.type === "order") return { ...action, orders: action.orders.map(withoutCloid) }
  if (action.type === "batchModify") {
    return { ...action, modifies: action.modifies.map((modify) => ({ ...modify, order: withoutCloid(modify.order) })) }
  }
  return action
}
