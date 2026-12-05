import type { z } from "zod"
import type { ToolContext } from "../tool"
import { defineHyperliquidCancel } from "./cancel"
import type { cancelInput, cancelOutput } from "./cancel.schema"
import { cleanVenueToolRigs, makeVenueToolRig, type VenueToolRig } from "./venue.rig"
import { OWNER } from "./write.fixtures"

/** The client order ids of the two open orders a rig starts with, and the ids of the orders. */
export const CLOID_1 = "0x0123456789abcdef0123456789abcdef"
export const CLOID_2 = "0xfedcba9876543210fedcba9876543210"
export const OID_1 = 1001
export const OID_2 = 1002

/** The result of the tool. */
export type CancelResult = z.output<typeof cancelOutput>

/** `web3_hyperliquid_cancel` wired to a fake venue, a fresh state directory and a clock a test moves. */
export type CancelRig = VenueToolRig<typeof cancelInput, typeof cancelOutput>

/** Removes the state directories the rigs made. */
export const cleanCancelRigs = cleanVenueToolRigs

/**
 * A rig whose two networks know `main` (Hardhat's first key; `savings` is a seed phrase), and whose own dex lists
 * BTC, ETH and SOL. On each network `main` holds two open BTC orders, `OID_1` and `OID_2`, with client ids
 * `CLOID_1` and `CLOID_2`.
 */
export function makeCancelRig(options: ToolContext["options"] = undefined): CancelRig {
  const rig = makeVenueToolRig(defineHyperliquidCancel, options)
  for (const state of [rig.fake.mainnet, rig.fake.testnet]) {
    state
      .account(OWNER)
      .addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", oid: OID_1, cloid: CLOID_1 })
      .addOpenOrder({ coin: "BTC", side: "A", price: "200", size: "1", oid: OID_2, cloid: CLOID_2 })
  }
  return rig
}

/** The raw arguments of the cancel of `OID_1` and `OID_2` on testnet's BTC, by the wallet `main`. */
export function cancelArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { network: "testnet", account: "main", coin: "BTC", oids: [OID_1, OID_2], ...changes }
}
