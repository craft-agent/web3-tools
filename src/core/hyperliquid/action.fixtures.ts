import assert from "node:assert/strict"
import { isToolError } from "../errors"
import { parseEvmAddress } from "../evm/address"
import { prepareVenueAction } from "./action.prepare"
import type { VenueActionRequest, WireAction } from "./action"

/** The nonce of every request here. */
export const NONCE = 1_700_000_000_123
/** An address as the wire writes it, in lower case. */
export const ADDRESS = "0x5e9ee1089755c3435139848e47e6635505d5a13a"
/** The same address with its EIP-55 capitals. */
export const CHECKSUMMED = parseEvmAddress(ADDRESS)
/** A token as the venue names it. */
export const USDC_SPOT = "USDC:0xeb62eee3685fc4c43992febcd9e75443"
/** A client order id. */
export const CLOID = "0x1234567890abcdef1234567890abcdef"

/** A request for mainnet made of whatever `action` is, with an expiry, so that a test can break it. */
export const l1 = (action: unknown, change: object = {}): unknown => ({
  network: "mainnet",
  nonce: NONCE,
  expiresAfter: NONCE + 60_000,
  action,
  ...change,
})
/** A request for testnet, which no expiry goes with: for a user-signed action. */
export const user = (action: unknown, change: object = {}): unknown => ({
  network: "testnet",
  nonce: NONCE,
  action,
  ...change,
})

/** An order leg, valid until `change` breaks one of its fields; so are the requests below, which take such a change. */
export const leg = (change: object = {}): object => ({
  asset: 4,
  isBuy: true,
  price: "1670.1",
  size: "0.0147",
  reduceOnly: false,
  type: { limit: "Ioc" },
  ...change,
})
export const order = (change: object = {}): unknown => l1({ type: "order", orders: [leg(change)], grouping: "na" })
export const cancel = (change: object = {}): unknown =>
  l1({ type: "cancel", cancels: [{ asset: 4, oid: 7, ...change }] })
export const send = (change: object = {}): unknown =>
  user({ type: "usdSend", destination: ADDRESS, amount: "12.5", ...change })
export const asset = (change: object = {}): unknown =>
  user({
    type: "sendAsset",
    destination: ADDRESS,
    sourceDex: "spot",
    destinationDex: "",
    token: USDC_SPOT,
    amount: "1",
    ...change,
  })
export const evm = (change: object = {}): unknown =>
  user({
    type: "sendToEvmWithData",
    amount: "1",
    sourceDex: "",
    destinationRecipient: ADDRESS,
    destinationChainId: 3,
    ...change,
  })

/** The wire of `request`, which a test builds without the types' help. */
export function wireOf(request: unknown): WireAction {
  return prepareVenueAction(request as VenueActionRequest).action
}

/** Fails unless `request` is refused as `invalid_argument`, in a message that begins as every action's does. */
export function expectInvalid(request: unknown): void {
  try {
    prepareVenueAction(request as VenueActionRequest)
  } catch (error) {
    assert(isToolError(error) && error.code === "invalid_argument", `expected invalid_argument, got ${error}`)
    assert(error.message.startsWith("The action "), `expected "The action …", got "${error.message}"`)
    return
  }
  assert.fail("the request was prepared")
}
