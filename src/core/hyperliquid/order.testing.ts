import type { z } from "zod"
import type { ToolContext } from "../tool"
import { SPOT_INDEX } from "./cancel.fixtures"
import { defineHyperliquidOrder } from "./order"
import type { orderInput, orderOutput } from "./order.schema"
import { cleanVenueToolRigs, makeVenueToolRig, type VenueToolRig } from "./venue.rig"
import { OWNER } from "./write.fixtures"

/** The result of the tool. */
export type OrderResult = z.output<typeof orderOutput>

/** `web3_hyperliquid_order` wired to a fake venue, a fresh state directory and a clock a test moves. */
export type OrderRig = VenueToolRig<typeof orderInput, typeof orderOutput>

/** Removes the state directories the rigs made. */
export const cleanOrderRigs = cleanVenueToolRigs

/**
 * A rig whose two networks know `main` (Hardhat's first key; `savings` is a seed phrase), with no open order. Each
 * network lists BTC, ETH and SOL on the venue's own dex (4 size decimals, a mid of 100.25 and a mark of 100.2), the
 * builder dex `xyz` with `GOLD` (asset 110000) and the spot pair PURR/USDC at index 107 (asset 10107, a mid of 1.5).
 */
export function makeOrderRig(options: ToolContext["options"] = undefined): OrderRig {
  return seedOrderVenue(makeVenueToolRig(defineHyperliquidOrder, options))
}

/** Gives the rig's two networks what `makeOrderRig` describes, so any tool's rig can trade there. */
export function seedOrderVenue<Rig extends Pick<VenueToolRig<any, any>, "fake">>(rig: Rig): Rig {
  for (const state of [rig.fake.mainnet, rig.fake.testnet]) {
    state.account(OWNER)
    state
      .addDex({ name: "xyz", markets: ["GOLD"] })
      .addToken({ name: "PURR", index: 1 })
      .addPair({ base: "PURR", quote: "USDC", index: SPOT_INDEX, isCanonical: true })
  }
  return rig
}

/** The raw arguments of a limit buy of 1 BTC at 100 on testnet by the wallet `main`, which rests below the mid. */
export function orderArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    network: "testnet",
    account: "main",
    coin: "BTC",
    side: "buy",
    type: "limit",
    size: "1",
    price: "100",
    ...changes,
  }
}

/** The action the fake's exchange received at its `place`-th post. */
export function postedAction(
  rig: Pick<VenueToolRig<any, any>, "posts">,
  place = 0,
): { type: string; orders: Record<string, unknown>[]; grouping: string } {
  return (rig.posts()[place]?.body as { action: ReturnType<typeof postedAction> }).action
}

/** The ids of the open orders of `main` on the own dex of testnet, in the order the venue lists them. */
export function openOids(rig: Pick<VenueToolRig<any, any>, "fake">): number[] {
  return (rig.fake.testnet.account(OWNER).openOrdersAnswer(null) as { oid: number }[]).map((order) => order.oid)
}
