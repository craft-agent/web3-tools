import type { FakeVenue } from "./testing"
import { OWNER } from "./write.fixtures"

/** The index of the spot pair the fixtures add, which its asset id is computed from. */
export const SPOT_INDEX = 107

/** The ids of the open orders the fixtures add: one on the builder dex, one on the spot pair. */
const DEX_ORDER_OID = 3001
const SPOT_ORDER_OID = 3002

/**
 * Adds to both networks of `rig` a builder dex `xyz` with the market `GOLD` (its asset id is 110000), and the spot
 * pair PURR/USDC at index 107 (asset id 10107) with the open orders 3001 on the dex and 3002 on the pair, both
 * of `main`.
 */
export function addMarkets(rig: { fake: FakeVenue }): void {
  for (const state of [rig.fake.mainnet, rig.fake.testnet]) {
    state
      .addDex({ name: "xyz", markets: ["GOLD"] })
      .addToken({ name: "PURR", index: 1 })
      .addPair({ base: "PURR", quote: "USDC", index: SPOT_INDEX, isCanonical: true })
    state
      .account(OWNER)
      .addOpenOrder({ coin: "xyz:GOLD", side: "B", price: "10", size: "1", oid: DEX_ORDER_OID })
      .addOpenOrder({ coin: `@${SPOT_INDEX}`, side: "B", price: "1", size: "1", oid: SPOT_ORDER_OID })
  }
}
