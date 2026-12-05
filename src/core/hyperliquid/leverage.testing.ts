import type { z } from "zod"
import type { ToolContext } from "../tool"
import { defineHyperliquidLeverage } from "./leverage"
import type { leverageInput, leverageOutput } from "./leverage.schema"
import { seedOrderVenue } from "./order.testing"
import { cleanVenueToolRigs, makeVenueToolRig, type VenueToolRig } from "./venue.rig"
import { OWNER } from "./write.fixtures"

/** The result of the tool. */
export type LeverageResult = z.output<typeof leverageOutput>

/** `web3_hyperliquid_leverage` wired to a fake venue, a fresh state directory and a clock a test moves. */
export type LeverageRig = VenueToolRig<typeof leverageInput, typeof leverageOutput>

/** Removes the state directories the rigs made. */
export const cleanLeverageRigs = cleanVenueToolRigs

/** The builder dex a rig adds, whose collateral token is USDH (index 360). */
export const ISO_DEX = "iso"

/** The asset id of `iso:ONLY`, the first market of the builder dex `iso`, which is the third dex (`100000 + 2 × 10000`). */
export const ISO_ONLY_ASSET = 120_000

/**
 * The order rig's venue (BTC, ETH and SOL on the own dex, with 20x as the most each takes; the builder dex `xyz` with
 * `GOLD`, the spot pair at index 107) and the builder dex `iso`, whose margin is the token USDH and whose markets are
 * `ONLY` (no cross), `STRICT` (strict isolated), `OLD` (delisted), `LOW` (at most 3x) and `PLAIN`. On both networks
 * `main` holds a cross long of 2 BTC, an isolated short of 3 ETH (5x, 50 of margin), an isolated long of 1.5 `xyz:GOLD`
 * (3x, 20 of margin) and isolated positions of 1 in `iso:ONLY` (4x, 8 of margin) and in `iso:STRICT` (3x, 6 of margin).
 */
export function makeLeverageRig(options: ToolContext["options"] = undefined): LeverageRig {
  const rig = seedOrderVenue(makeVenueToolRig(defineHyperliquidLeverage, options))
  for (const state of [rig.fake.mainnet, rig.fake.testnet]) {
    state.addToken({ name: "USDH", index: 360 }).addDex({
      name: ISO_DEX,
      collateralToken: 360,
      markets: [
        { name: "ONLY", marginMode: "noCross" },
        { name: "STRICT", marginMode: "strictIsolated" },
        { name: "OLD", delisted: true },
        { name: "LOW", maxLeverage: 3 },
        "PLAIN",
      ],
    })
    state
      .account(OWNER)
      .addPosition("BTC", { size: "2" })
      .addPosition("ETH", { size: "-3", leverage: { type: "isolated", value: 5, rawUsd: "50.0" } })
      .addPosition("xyz:GOLD", { size: "1.5", leverage: { type: "isolated", value: 3, rawUsd: "20.0" } })
      .addPosition("iso:ONLY", { size: "1", leverage: { type: "isolated", value: 4, rawUsd: "8.0" } })
      .addPosition("iso:STRICT", { size: "1", leverage: { type: "isolated", value: 3, rawUsd: "6.0" } })
  }
  return rig
}

/** The raw arguments of a change of BTC's leverage to 5x in cross, on testnet by the wallet `main`. */
export function leverageArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    network: "testnet",
    account: "main",
    coin: "BTC",
    kind: "leverage",
    leverage: 5,
    mode: "cross",
    ...changes,
  }
}

/** The raw arguments of 10 of margin added to the isolated short of ETH, on testnet by the wallet `main`. */
export function marginArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    network: "testnet",
    account: "main",
    coin: "ETH",
    kind: "margin",
    amount: "10",
    direction: "add",
    ...changes,
  }
}

/** The margin `main`'s isolated position in `coin` holds on testnet, as the venue writes it. */
export function marginOf(rig: Pick<VenueToolRig<any, any>, "fake">, coin: string): string | undefined {
  return rig.fake.testnet.account(OWNER).isolatedMargin(coin)
}
