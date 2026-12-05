import type { L1Action, OrderLeg, UserAction, WireAction } from "./action"
import type { VenueSignature } from "./signature"
import { VECTOR_NONCE } from "./sign.vectors"

/** The cloids, the destination and the token the vectors were made with. */
const C1 = "0x1234567890abcdef1234567890abcdef"
const C2 = "0x00000000000000000000000000000002"
const C3 = "0x00000000000000000000000000000003"
const DEST = "0x5e9ee1089755c3435139848e47e6635505d5a13a"
const USDC_SPOT = "USDC:0xeb62eee3685fc4c43992febcd9e75443"

const limit = (tif: "Gtc" | "Alo" | "Ioc"): OrderLeg["type"] => ({ limit: tif })
const trigger = (price: string, kind: "tp" | "sl"): OrderLeg["type"] => ({ trigger: { price, kind } })

function leg(
  asset: number,
  isBuy: boolean,
  price: string,
  size: string,
  reduceOnly: boolean,
  type: OrderLeg["type"],
  cloid?: string,
): OrderLeg {
  return { asset, isBuy, price, size, reduceOnly, type, ...(cloid === undefined ? {} : { cloid }) }
}

const IOC_BUY = leg(4, true, "1670.1", "0.0147", false, limit("Ioc"))

/** The L1 actions of `L1_VECTORS`, by the name `gen_actions.py` gave them. */
export const L1_ACTIONS: Record<string, L1Action> = {
  order: { type: "order", orders: [IOC_BUY], grouping: "na" },
  order_legs: {
    type: "order",
    orders: [
      leg(0, true, "65000", "0.01", false, limit("Gtc"), C1),
      leg(0, false, "63000", "0.01", true, trigger("70000", "tp"), C2),
      leg(0, false, "54000", "0.01", true, trigger("60000", "sl"), C3),
    ],
    grouping: "normalTpsl",
  },
  position_legs: {
    type: "order",
    orders: [
      leg(1, false, "2700", "1.5", true, trigger("3000", "tp")),
      leg(1, false, "2250", "1.5", true, trigger("2500", "sl")),
    ],
    grouping: "positionTpsl",
  },
  order_spot: { type: "order", orders: [leg(10107, false, "25.5", "3.25", false, limit("Alo"))], grouping: "na" },
  order_builder_dex: {
    type: "order",
    orders: [leg(110003, true, "0.012345", "1200", false, limit("Gtc"))],
    grouping: "na",
  },
  order_reduce: { type: "order", orders: [leg(4, false, "1500", "0.0147", true, limit("Ioc"))], grouping: "na" },
  cancel: { type: "cancel", cancels: [{ asset: 4, oid: 91490942 }] },
  cancel_by_cloid: { type: "cancelByCloid", cancels: [{ asset: 4, cloid: C1 }] },
  modify: {
    type: "batchModify",
    modifies: [{ oid: 91490942, order: leg(4, true, "1650", "0.02", false, limit("Gtc")) }],
  },
  modify_by_cloid: {
    type: "batchModify",
    modifies: [{ oid: C1, order: leg(4, true, "1650", "0.02", false, limit("Gtc"), C1) }],
  },
  leverage_cross: { type: "updateLeverage", asset: 4, isCross: true, leverage: 5 },
  leverage_isolated: { type: "updateLeverage", asset: 110003, isCross: false, leverage: 3 },
  margin_add: { type: "updateIsolatedMargin", asset: 4, ntli: 1500000 },
  margin_remove: { type: "updateIsolatedMargin", asset: 4, ntli: -1500000 },
  margin_large: { type: "updateIsolatedMargin", asset: 4, ntli: 5000000000 },
}

/** The SDK's published actions that are orders, by the name its tests give them. */
export const PUBLISHED_ACTIONS: Record<string, L1Action> = {
  sdk_order: { type: "order", orders: [leg(1, true, "100", "100", false, limit("Gtc"))], grouping: "na" },
  sdk_cloid: {
    type: "order",
    orders: [leg(1, true, "100", "100", false, limit("Gtc"), "0x00000000000000000000000000000001")],
    grouping: "na",
  },
  sdk_trigger: { type: "order", orders: [leg(1, true, "100", "100", false, trigger("103", "sl"))], grouping: "na" },
  sdk_phantom: { type: "order", orders: [IOC_BUY], grouping: "na" },
}

/** The SDK's own test action that is no kind of ours. */
export const SDK_DUMMY_WIRE: WireAction = { type: "dummy", num: 100000000000 }

function sendAsset(sourceDex: "" | "spot", destinationDex: "" | "spot"): UserAction {
  return { type: "sendAsset", destination: DEST, sourceDex, destinationDex, token: USDC_SPOT, amount: "12.5" }
}

function sendAssetWire(sourceDex: string, destinationDex: string): WireAction {
  return {
    type: "sendAsset",
    destination: DEST,
    sourceDex,
    destinationDex,
    token: USDC_SPOT,
    amount: "12.5",
    fromSubAccount: "",
    nonce: VECTOR_NONCE,
  }
}

function sendToEvm(sourceDex: "" | "spot", destinationChainId: number): UserAction {
  return { type: "sendToEvmWithData", amount: "10.5", sourceDex, destinationRecipient: DEST, destinationChainId }
}

function sendToEvmWire(sourceDex: string, destinationChainId: number): WireAction {
  return {
    type: "sendToEvmWithData",
    token: "USDC",
    amount: "10.5",
    sourceDex,
    destinationRecipient: DEST,
    addressEncoding: "hex",
    destinationChainId,
    gasLimit: 200000,
    data: "0x",
    nonce: VECTOR_NONCE,
  }
}

/** The user-signed actions of `USER_VECTORS`: each as the package takes it, and the wire the SDK signed (before the chain fields). */
export const USER_CASES: Record<string, { action: UserAction; wire: WireAction }> = {
  usd_send: {
    action: { type: "usdSend", destination: DEST, amount: "12.5" },
    wire: { destination: DEST, amount: "12.5", time: VECTOR_NONCE, type: "usdSend" },
  },
  spot_send: {
    action: { type: "spotSend", destination: DEST, token: USDC_SPOT, amount: "12.5" },
    wire: { destination: DEST, amount: "12.5", token: USDC_SPOT, time: VECTOR_NONCE, type: "spotSend" },
  },
  class_transfer_to_perp: {
    action: { type: "usdClassTransfer", amount: "12.5", toPerp: true },
    wire: { type: "usdClassTransfer", amount: "12.5", toPerp: true, nonce: VECTOR_NONCE },
  },
  class_transfer_to_spot: {
    action: { type: "usdClassTransfer", amount: "12.5", toPerp: false },
    wire: { type: "usdClassTransfer", amount: "12.5", toPerp: false, nonce: VECTOR_NONCE },
  },
  send_asset_to_perp: { action: sendAsset("spot", ""), wire: sendAssetWire("spot", "") },
  send_asset_to_spot: { action: sendAsset("spot", "spot"), wire: sendAssetWire("spot", "spot") },
  send_to_evm_perp: { action: sendToEvm("", 3), wire: sendToEvmWire("", 3) },
  send_to_evm_spot: { action: sendToEvm("spot", 6), wire: sendToEvmWire("spot", 6) },
}

/** The rows of a vectors text: one array of columns for each line that is not empty. */
export function vectorRows(text: string): string[][] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => line.split(/\s+/))
}

/** The signature a vector's `r`, `s` and `v` columns give. */
export function vectorSignature(r: string, s: string, v: string): VenueSignature {
  if (v !== "27" && v !== "28") throw new Error(`a vector's v is 27 or 28, not ${v}`)
  return { r, s, v: Number(v) as VenueSignature["v"] }
}
