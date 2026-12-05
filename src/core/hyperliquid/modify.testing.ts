import type { z } from "zod"
import type { ToolContext } from "../tool"
import { CLOID_1, CLOID_2, OID_1, OID_2 } from "./cancel.testing"
import { defineHyperliquidModify } from "./modify"
import type { modifyInput, modifyOutput } from "./modify.schema"
import { seedOrderVenue } from "./order.testing"
import { cleanVenueToolRigs, makeVenueToolRig, type VenueToolRig } from "./venue.rig"
import { OWNER } from "./write.fixtures"

export { CLOID_1, CLOID_2, OID_1, OID_2 }

/** The ids of the other open orders a rig starts with: a reduce-only sell, a take-profit, a spot buy and a builder dex's buy. */
export const OID_REDUCE = 1003
export const OID_TRIGGER = 1004
export const OID_SPOT = 1005
export const OID_GOLD = 1006
export const CLOID_REDUCE = "0x11111111111111111111111111111111"
export const CLOID_GOLD = "0x66666666666666666666666666666666"

/** The result of the tool. */
export type ModifyResult = z.output<typeof modifyOutput>

/** `web3_hyperliquid_modify` wired to a fake venue, a fresh state directory and a clock a test moves. */
export type ModifyRig = VenueToolRig<typeof modifyInput, typeof modifyOutput>

/** Removes the state directories the rigs made. */
export const cleanModifyRigs = cleanVenueToolRigs

/**
 * The order rig's venue (BTC, ETH and SOL on the own dex with a mid of 100.25 and a mark of 100.2, the builder dex
 * `xyz` with `GOLD`, the spot pair at index 107 with a mid of 1.5), where `main` has these open orders on both
 * networks: a BTC buy of 1 at 100 (`OID_1`, `CLOID_1`), a post-only BTC sell of 1 at 200 (`OID_2`, `CLOID_2`), a
 * reduce-only BTC sell of 0.5 at 150 (`OID_REDUCE`), a BTC take-profit trigger (`OID_TRIGGER`), a buy of 10 of the
 * spot pair at 1.4 (`OID_SPOT`) and a buy of 1 `xyz:GOLD` at 100 (`OID_GOLD`). It holds no position.
 */
export function makeModifyRig(options: ToolContext["options"] = undefined): ModifyRig {
  const rig = seedOrderVenue(makeVenueToolRig(defineHyperliquidModify, options))
  for (const state of [rig.fake.mainnet, rig.fake.testnet]) {
    state
      .account(OWNER)
      .addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", oid: OID_1, cloid: CLOID_1 })
      .addOpenOrder({ coin: "BTC", side: "A", price: "200", size: "1", oid: OID_2, cloid: CLOID_2, tif: "Alo" })
      .addOpenOrder({
        coin: "BTC",
        side: "A",
        price: "150",
        size: "0.5",
        oid: OID_REDUCE,
        cloid: CLOID_REDUCE,
        reduceOnly: true,
      })
      .addOpenOrder({
        coin: "BTC",
        side: "A",
        price: "110",
        size: "1",
        oid: OID_TRIGGER,
        reduceOnly: true,
        type: "Take Profit Market",
        tif: null,
        trigger: { price: "110", condition: "Price above 110" },
      })
      .addOpenOrder({ coin: "@107", side: "B", price: "1.4", size: "10", oid: OID_SPOT })
      .addOpenOrder({ coin: "xyz:GOLD", side: "B", price: "100", size: "1", oid: OID_GOLD, cloid: CLOID_GOLD })
  }
  return rig
}

/** The raw arguments of the modify of the BTC buy `OID_1` to a size of 1 at 99, on testnet by the wallet `main`. */
export function modifyArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { network: "testnet", account: "main", coin: "BTC", oid: OID_1, price: "99", size: "1", ...changes }
}
