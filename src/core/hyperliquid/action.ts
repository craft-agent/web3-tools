import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { isToolError, ToolError } from "../errors"
import { parseEvmAddress } from "../evm/address"
import type { MsgpackValue } from "./msgpack"

/** One order of an order action, or the order a modify puts in the place of another. */
export type OrderLeg = {
  asset: number
  isBuy: boolean
  /** A decimal string: the limit price, or for a trigger the worst price the venue fills at. */
  price: string
  size: string
  reduceOnly: boolean
  type: { limit: "Gtc" | "Alo" | "Ioc" } | { trigger: { price: string; kind: "tp" | "sl" } }
  /** `0x` and 32 lower case hex digits. */
  cloid?: string
}

/** The actions the account signs with an expiry: the venue's L1 actions. `ntli` is whole micro-USD, and a negative one removes margin. */
export type L1Action =
  | { type: "order"; orders: readonly OrderLeg[]; grouping: "na" | "normalTpsl" | "positionTpsl" }
  | { type: "cancel"; cancels: readonly { asset: number; oid: number }[] }
  | { type: "cancelByCloid"; cancels: readonly { asset: number; cloid: string }[] }
  | { type: "batchModify"; modifies: readonly { oid: number | string; order: OrderLeg }[] }
  | { type: "updateLeverage"; asset: number; isCross: boolean; leverage: number }
  | { type: "updateIsolatedMargin"; asset: number; ntli: number }

/** The actions the account signs as typed data, with no expiry. `token` is `NAME:0x` and 32 hex digits. */
export type UserAction =
  | { type: "usdSend"; destination: string; amount: string }
  | { type: "spotSend"; destination: string; token: string; amount: string }
  | {
      type: "sendAsset"
      destination: string
      sourceDex: "" | "spot"
      destinationDex: "" | "spot"
      token: string
      amount: string
    }
  | { type: "usdClassTransfer"; amount: string; toPerp: boolean }
  | {
      type: "sendToEvmWithData"
      amount: string
      sourceDex: "" | "spot"
      destinationRecipient: string
      destinationChainId: number
    }

/** Every kind of action the package signs. */
export type VenueAction = L1Action | UserAction

/** An action to sign, with the network it is for, its nonce and, for an L1 action, the time after which it is void. */
export type VenueActionRequest = {
  network: HyperliquidNetworkKey
  nonce: number
  /** Milliseconds since the epoch: required of an L1 action, refused for any other. */
  expiresAfter?: number
  action: VenueAction
}

/** An action as the venue's request holds it: JSON-safe, its keys in the order the venue hashes them. */
export type WireAction = { [key: string]: MsgpackValue }

/** The kinds of L1 action; a key of this table is a kind. */
const L1_KINDS: Record<L1Action["type"], true> = {
  order: true,
  cancel: true,
  cancelByCloid: true,
  batchModify: true,
  updateLeverage: true,
  updateIsolatedMargin: true,
}

const TIME_IN_FORCE = ["Gtc", "Alo", "Ioc"] as const
const TRIGGER_KINDS = ["tp", "sl"] as const
const GROUPINGS = ["na", "normalTpsl", "positionTpsl"] as const

const MAX_ORDERS = 3
const MAX_CANCELS = 10

/** The most decimals the venue takes in a price, a size or an amount. */
const MAX_DECIMALS = 8

/** The largest asset index, chain id and other 32-bit number. */
export const UINT32_MAX = 0xffffffff

/** `digits` or `digits.digits`: no sign, no exponent, no bare point. */
const NUMBER_PATTERN = /^(\d+)(?:\.(\d+))?$/

const CLOID_PATTERN = /^0x[0-9a-f]{32}$/

/** `NAME:0x` and 32 lower case hex digits; the name holds no colon and no whitespace. */
const TOKEN_PATTERN = /^[^\s:]+:0x[0-9a-f]{32}$/

/** A refusal of an action's field, as `invalid_argument`. */
export function invalid(problem: string): ToolError {
  return new ToolError("invalid_argument", `The action ${problem}`)
}

/** Whether `action` is an L1 action, which carries an expiry, rather than a user-signed one. */
export function isL1Action(action: VenueAction): action is L1Action {
  return Object.hasOwn(L1_KINDS, action.type)
}

/**
 * `value` if it is a whole number from `min` to `max`, else `invalid_argument`
 * naming `what`. A safe integer is the largest a number can be.
 */
export function wholeNumber(value: unknown, what: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? `from ${min}` : `from ${min} to ${max}`
    throw invalid(`needs ${what} that is a whole number ${range}.`)
  }
  return value
}

/** `value` if it is `true` or `false`, else `invalid_argument` naming `what`. */
export function flag(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") throw invalid(`needs ${what} that is true or false.`)
  return value
}

/** `value` if it is one of `allowed`, else `invalid_argument` naming `what` and listing them. */
export function choice<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  const found = allowed.find((candidate) => candidate === value)
  if (found === undefined)
    throw invalid(`needs ${what} that is one of ${allowed.map((item) => `"${item}"`).join(", ")}.`)
  return found
}

/**
 * `text` as the venue's wire writes a number: digits and an optional fraction
 * only, with no leading zero but the one before a point and no trailing zero
 * (`"1670.10"` is `"1670.1"`, `"83447.0"` is `"83447"`). One that has more
 * than 8 decimals after that, or is zero, is `invalid_argument`; it is never
 * rounded.
 */
export function wireNumber(text: unknown, what: string): string {
  const match = typeof text === "string" ? NUMBER_PATTERN.exec(text) : null
  if (match === null) throw invalid(`needs ${what} that is a plain decimal number, such as "1670.1".`)
  const whole = match[1].replace(/^0+(?=\d)/, "")
  const fraction = (match[2] ?? "").replace(/0+$/, "")
  if (fraction.length > MAX_DECIMALS) throw invalid(`has ${what} with more than ${MAX_DECIMALS} decimals.`)
  if (whole === "0" && fraction === "") throw invalid(`needs ${what} above zero.`)
  return fraction === "" ? whole : `${whole}.${fraction}`
}

/** The lower case form of the EVM address `text`, which `what` names; a mixed case one must carry its checksum. */
export function wireAddress(text: unknown, what: string): string {
  try {
    if (typeof text === "string") return parseEvmAddress(text).toLowerCase()
  } catch (error) {
    if (!isToolError(error)) throw error
    throw invalid(`has ${what} that is not valid: ${error.message}`)
  }
  throw invalid(`needs ${what} that is an EVM address.`)
}

/** `text` if it is a token as the venue names it, `NAME:0x` and 32 lower case hex digits. */
export function wireToken(text: unknown): string {
  if (typeof text !== "string" || !TOKEN_PATTERN.test(text)) {
    throw invalid('needs a token that is a name, a colon and 0x with 32 lower case hex digits, as "USDC:0xeb62…".')
  }
  return text
}

/** `list` if it holds from `min` to `max` items, else `invalid_argument` naming `what`. */
function itemsOf<T>(list: readonly T[], min: number, max: number, what: string): readonly T[] {
  if (list.length < min || list.length > max) {
    throw invalid(`needs ${min === max ? min : `${min} to ${max}`} ${what}, not ${list.length}.`)
  }
  return list
}

function checkCloid(value: unknown): string {
  if (typeof value !== "string" || !CLOID_PATTERN.test(value)) {
    throw invalid("needs a client order id that is 0x and 32 lower case hex digits.")
  }
  return value
}

function asset(value: unknown): number {
  return wholeNumber(value, "an asset", 0, UINT32_MAX)
}

function oid(value: unknown): number {
  return wholeNumber(value, "an order id", 1, Number.MAX_SAFE_INTEGER)
}

function nonzeroMicroUsd(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value === 0) {
    throw invalid("needs a margin change that is a nonzero whole number of micro-USD.")
  }
  return value
}

function orderTypeWire(type: OrderLeg["type"]): WireAction {
  if ("limit" in type) return { limit: { tif: choice(type.limit, TIME_IN_FORCE, "a time in force") } }
  if ("trigger" in type) {
    return {
      trigger: {
        isMarket: true,
        triggerPx: wireNumber(type.trigger.price, "a trigger price"),
        tpsl: choice(type.trigger.kind, TRIGGER_KINDS, "a trigger kind"),
      },
    }
  }
  throw invalid("needs an order that is a limit or a trigger.")
}

function orderWire(leg: OrderLeg): WireAction {
  const wire: WireAction = {
    a: asset(leg.asset),
    b: flag(leg.isBuy, "a side"),
    p: wireNumber(leg.price, "a price"),
    s: wireNumber(leg.size, "a size"),
    r: flag(leg.reduceOnly, "a reduce-only flag"),
    t: orderTypeWire(leg.type),
  }
  if (leg.cloid !== undefined) wire.c = checkCloid(leg.cloid)
  return wire
}

/**
 * The wire object of an L1 action, its keys in the order the venue hashes
 * them, after the structural checks of its fields; a field that fails is
 * `invalid_argument`. The market's own rules (tick, lot, bounds) are the
 * order tools' to add.
 */
export function l1ActionWire(action: L1Action): WireAction {
  switch (action.type) {
    case "order":
      return {
        type: "order",
        orders: itemsOf(action.orders, 1, MAX_ORDERS, "orders").map(orderWire),
        grouping: choice(action.grouping, GROUPINGS, "a grouping"),
      }
    case "cancel":
      return {
        type: "cancel",
        cancels: itemsOf(action.cancels, 1, MAX_CANCELS, "cancels").map((cancel) => ({
          a: asset(cancel.asset),
          o: oid(cancel.oid),
        })),
      }
    case "cancelByCloid":
      return {
        type: "cancelByCloid",
        cancels: itemsOf(action.cancels, 1, MAX_CANCELS, "cancels").map((cancel) => ({
          asset: asset(cancel.asset),
          cloid: checkCloid(cancel.cloid),
        })),
      }
    case "batchModify":
      return {
        type: "batchModify",
        modifies: itemsOf(action.modifies, 1, 1, "modifies").map((modify) => ({
          oid: typeof modify.oid === "string" ? checkCloid(modify.oid) : oid(modify.oid),
          order: orderWire(modify.order),
        })),
      }
    case "updateLeverage":
      return {
        type: "updateLeverage",
        asset: asset(action.asset),
        isCross: flag(action.isCross, "a margin mode"),
        leverage: wholeNumber(action.leverage, "a leverage", 1, Number.MAX_SAFE_INTEGER),
      }
    case "updateIsolatedMargin":
      return {
        type: "updateIsolatedMargin",
        asset: asset(action.asset),
        isBuy: true,
        ntli: nonzeroMicroUsd(action.ntli),
      }
    default:
      throw invalid("is of a kind the package does not sign.")
  }
}
