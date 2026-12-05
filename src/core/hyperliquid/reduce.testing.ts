import type { z } from "zod"
import type { ToolContext } from "../tool"
import { seedOrderVenue } from "./order.testing"
import { defineHyperliquidReduce } from "./reduce"
import type { reduceInput, reduceOutput } from "./reduce.schema"
import { cleanVenueToolRigs, makeVenueToolRig, type VenueToolRig } from "./venue.rig"
import { OWNER } from "./write.fixtures"

/** The result of the tool. */
export type ReduceResult = z.output<typeof reduceOutput>

/** `web3_hyperliquid_reduce` wired to a fake venue, a fresh state directory and a clock a test moves. */
export type ReduceRig = VenueToolRig<typeof reduceInput, typeof reduceOutput>

/** Removes the state directories the rigs made. */
export const cleanReduceRigs = cleanVenueToolRigs

/**
 * The order rig's venue (BTC, ETH and SOL on the own dex with a mid of 100.25 and a mark of 100.2, the builder dex
 * `xyz` with `GOLD`, the spot pair at index 107), where `main` holds a long of 2 BTC, a short of 3 ETH and a long of
 * 1.5 `xyz:GOLD`, on both networks.
 */
export function makeReduceRig(options: ToolContext["options"] = undefined): ReduceRig {
  const rig = seedOrderVenue(makeVenueToolRig(defineHyperliquidReduce, options))
  for (const state of [rig.fake.mainnet, rig.fake.testnet]) {
    state
      .account(OWNER)
      .addPosition("BTC", { size: "2" })
      .addPosition("ETH", { size: "-3" })
      .addPosition("xyz:GOLD", { size: "1.5" })
  }
  return rig
}

/** The raw arguments of a close of 1 of the long BTC by selling, at a worst price of 99, on testnet by the wallet `main`. */
export function reduceArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    network: "testnet",
    account: "main",
    coin: "BTC",
    kind: "close",
    side: "sell",
    size: "1",
    price: "99",
    ...changes,
  }
}

/** The raw arguments of a take-profit and stop-loss on the whole long BTC. */
export function tpslArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return reduceArgs({ kind: "tpsl", size: "2", price: undefined, tp: "110", sl: "90", ...changes })
}
