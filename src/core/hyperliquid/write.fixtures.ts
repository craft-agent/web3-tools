import { hyperliquidNetwork, type HyperliquidNetworkKey } from "../chains/hyperliquid"
import type { ToolRuntime } from "../runtime"
import { signVenueAction, type SignedVenueAction } from "../signer/sign.hyperliquid"
import { fakeRuntime, HARDHAT_KEY_0, makeStateDir, writeWallet } from "../signer/testing"
import type { WriteSender } from "../write/types"
import type { L1Action } from "./action"
import type { FakeVenue } from "./testing"
import { EXCHANGE_PATH } from "./testing.exchange"

/** The address Hardhat's first key opens, which the wallet `main` signs as. */
export const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

/** The wallet `main` as a write's sender. */
export const SENDER: WriteSender = { label: "main", index: null, address: OWNER }

/** The id of the open order a venue rig holds for `main`, on asset 0 (BTC on the venue's own dex). */
export const OPEN_ORDER_OID = 1001

/** An action that cancels the order 1001 of asset 0 (BTC on the venue's own dex). */
export const CANCEL: L1Action = { type: "cancel", cancels: [{ asset: 0, oid: OPEN_ORDER_OID }] }

/** An action the fake does not apply: a limit order. */
export const ORDER: L1Action = {
  type: "order",
  orders: [{ asset: 0, isBuy: true, price: "1", size: "1", reduceOnly: false, type: { limit: "Gtc" } }],
  grouping: "na",
}

const MINUTE_MS = 60_000

/** A runtime with the given clock and a state directory holding the wallet `main`; the test removes the directory. */
export function walletOf(now: () => number = () => 0): { runtime: ToolRuntime; stateDir: string } {
  const stateDir = makeStateDir()
  writeWallet(stateDir, "main", HARDHAT_KEY_0)
  return { runtime: fakeRuntime({}, { now }), stateDir }
}

/** `action` signed as `main` for `network` with `nonce` and an expiry a minute later unless `expiresAfter` says. */
export function signedBy(
  wallet: ReturnType<typeof walletOf>,
  nonce: number,
  options: { network?: HyperliquidNetworkKey; action?: L1Action; expiresAfter?: number } = {},
): Promise<SignedVenueAction> {
  const { network = "testnet", action = CANCEL, expiresAfter = nonce + MINUTE_MS } = options
  return signVenueAction(SENDER, { network, nonce, expiresAfter, action }, wallet.runtime, wallet.stateDir)
}

/** Posts `body`, as JSON text unless it is a string, to the fake's `/exchange` on `network`, as the client would. */
export function postTo(
  fake: FakeVenue,
  network: HyperliquidNetworkKey,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const init: RequestInit = { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }
  return fake.fetch(`${hyperliquidNetwork(network).api}${EXCHANGE_PATH}`, signal ? { ...init, signal } : init)
}
