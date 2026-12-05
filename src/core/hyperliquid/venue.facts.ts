import type { CallFact, CallValue } from "../tool"
import { effectOf } from "./effect"
import type { ResolvedMarket } from "./resolve"

/** What the action does to the account's exposure, in the tool's words, from the action that is signed and never from the arguments. */
export function effectFact(action: Parameters<typeof effectOf>[0]): CallFact {
  return { label: "Effect", value: { text: effectOf(action) } }
}

/** The market as the venue names it, with its kind and, for a builder dex's perp, the dex: a name a deployer chose is a value, never the tool's words. */
export function marketFact(market: ResolvedMarket): CallFact {
  if (market.kind === "spot")
    return { label: "Market", value: { text: "{coin} (spot)", values: { coin: market.coin } } }
  const { name } = market.dex
  const value: CallValue =
    name === null
      ? { text: "{coin} (perp)", values: { coin: market.coin } }
      : { text: "{coin} (perp on the dex {dex})", values: { coin: market.coin, dex: name } }
  return { label: "Market", value }
}
