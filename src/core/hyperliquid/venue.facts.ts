import type { CallFact, CallValue } from "../tool"
import { effectOf } from "./effect"
import type { OrderLegPlan } from "./order.legs"
import type { ResolvedMarket } from "./resolve"

const LEG_LABELS = { tp: "Take profit", sl: "Stop loss" } as const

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

/** The price an order is given: a limit price is the best the order fills at, an immediate-or-cancel order's the worst. */
export function priceFact(price: string, worst: boolean): CallFact {
  const text = worst ? "at {price} at the worst" : "at {price} or better"
  return { label: "Price", value: { text, values: { price } } }
}

/** A leg's trigger and the worst price it fills at: a leg that sells fills down to it, one that buys up to it. */
export function legFact(leg: OrderLegPlan, sells: boolean): CallFact {
  const text = sells ? "triggers at {trigger}, fills down to {price}" : "triggers at {trigger}, fills up to {price}"
  return { label: LEG_LABELS[leg.kind], value: { text, values: { trigger: leg.trigger, price: leg.price } } }
}

/** How much the order trades, in the coin's units. */
export function sizeFact(size: string, coin: string): CallFact {
  return { label: "Size", value: { text: "{size} {coin}", values: { size, coin } } }
}

/** What the order is worth in the market's quote token: its size times its price, exact. */
export function notionalFact(notional: string, quote: string): CallFact {
  return { label: "Notional", value: { text: "{notional} {token}", values: { notional, token: quote } } }
}
