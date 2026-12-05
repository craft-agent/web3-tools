import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { resolveAccount } from "../signer/accounts"
import type { WriteSender } from "../write/types"
import type { OrderLeg } from "./action"
import { compareDecimals, formatExact, multiply, type Decimal } from "./decimal"
import { ANSWER } from "./listing.shared"
import { marketPath } from "./market.path"
import { ORDER_LEDGER_KIND, type OrderAction } from "./order.cloid"
import { checkTriggerSide, legPriceOf, type LegKind } from "./order.legs"
import { refusal } from "./order.refusal"
import type { OrderArgs } from "./order.schema"
import {
  PRICE_SIGNIFICANT_FIGURES,
  priceNeighbours,
  sizeNeighbours,
  trimDecimal,
  type StepNeighbours,
} from "./order.step"
import { resolveListedMarket, type ListedMarket, type ResolvedMarket } from "./resolve"
import { cutText } from "./text"
import { decimalOf } from "./venue.decimal"
import { spotMetaAnswer } from "./venue.dexs"
import type { Venue } from "./venue"
import type { VenueEnv, VenuePlan } from "./write.driver"

/** The venue refuses an order worth less than this, in the quote token of the market. */
const MIN_NOTIONAL: Decimal = { units: 10n, scale: 0 }

/** The token with this index is USDC on every network, and the margin of the venue's own dex. */
const USDC_TOKEN_INDEX = 0
const USDC_NAME = "USDC"

const TIME_IN_FORCE = { gtc: "Gtc", alo: "Alo", ioc: "Ioc" } as const

/** How an order rests or fills: a market order is an immediate-or-cancel limit order. */
export type OrderTif = keyof typeof TIME_IN_FORCE

/** One take-profit or stop-loss leg an order carries: its trigger and the worst price it fills at, as the wire writes them. */
export type OrderLegPlan = { kind: LegKind; trigger: string; price: string }

/** Everything an order is, resolved once: the one action `describe`, `gate` and `execute` all mean, and the prices its market gave. */
export type OrderPlan = {
  network: HyperliquidNetwork
  sender: WriteSender
  market: ResolvedMarket
  /** The path of the market a grant's `market` bound is measured as. */
  path: string
  /** The token the order's notional is in: a spot pair's quote token, or the margin token of a perp's dex. */
  quote: string
  side: OrderArgs["side"]
  type: OrderArgs["type"]
  tif: OrderTif
  size: string
  price: string
  /** Size times price, exact, in `quote`. */
  notional: string
  legs: OrderLegPlan[]
  /** The prices the listing gave when the plan was built; they decide nothing the plan signs and are checked by `checkOrderPrices`. */
  prices: { mid: Decimal | null; mark: Decimal | null }
  /** The action to sign: the order, then its legs in the order take-profit, stop-loss, without client order ids. */
  action: OrderAction
}

/** `valid below and above`, or the one valid price or size above when nothing valid lies below. */
function neighboursText(unit: "price" | "size", { below, above }: StepNeighbours): string {
  const nearest =
    below === null
      ? `the nearest valid ${unit} is ${formatExact(above)} (none below)`
      : `the nearest valid ${unit}s are ${formatExact(below)} below and ${formatExact(above)} above`
  return `${nearest}; it is never rounded.`
}

/** `text` as an exact decimal above 0, without trailing zeros; `what` names it in a refusal. */
function positive(text: string, what: string): Decimal {
  const value = trimDecimal(decimalOf(text))
  if (value.units === 0n) throw refusal(`${what} must be more than 0.`)
  return value
}

function sizeOn(text: string, market: ResolvedMarket): Decimal {
  const size = positive(text, "`size`")
  const near = sizeNeighbours(size, market.sz_decimals)
  if (near === null) return size
  throw refusal(
    `The \`size\` ${text} has more than the ${market.sz_decimals} decimals ${market.coin} takes; ${neighboursText("size", near)}`,
  )
}

function priceOn(what: "price" | LegKind, text: string, market: ResolvedMarket): Decimal {
  const price = positive(text, `\`${what}\``)
  const near = priceNeighbours(price, market.price_decimals)
  if (near === null) return price
  throw refusal(
    `The \`${what}\` ${text} is not on the price step of ${market.coin} (a whole number, or at most ${PRICE_SIGNIFICANT_FIGURES} significant figures and ${market.price_decimals} decimals); ${neighboursText("price", near)}`,
  )
}

/** The triggers of the legs the call asks for, take-profit first, each on the price step; two of one price are refused. */
function triggersOf({ tp, sl }: OrderArgs, market: ResolvedMarket): { kind: LegKind; trigger: Decimal }[] {
  const triggers: { kind: LegKind; trigger: Decimal }[] = []
  if (tp !== undefined) triggers.push({ kind: "tp", trigger: priceOn("tp", tp, market) })
  if (sl !== undefined) triggers.push({ kind: "sl", trigger: priceOn("sl", sl, market) })
  const [first, second] = triggers
  if (first && second && compareDecimals(first.trigger, second.trigger) === 0) {
    throw refusal("`tp` and `sl` are the same price; give two triggers.")
  }
  return triggers
}

/** The token the order's notional is in; a builder dex's margin token that is not USDC is found among the spot tokens. */
async function quoteTokenOf(venue: Venue, { market, collateralToken }: ListedMarket): Promise<string> {
  if (market.kind === "spot") return cutText(market.pair.quote.name)
  if (collateralToken === USDC_TOKEN_INDEX) return USDC_NAME
  const { tokens } = await venue.info({ type: "spotMeta" }, spotMetaAnswer, ANSWER.tokens)
  const token = tokens.find((entry) => entry.index === collateralToken)
  if (!token) throw venue.unexpected(ANSWER.tokens)
  return cutText(token.name)
}

/** The orders to sign: the order itself, then each leg as the reduce-only trigger order on the other side. */
function actionOf(
  market: ResolvedMarket,
  { side, tif, size, price, legs }: Pick<OrderPlan, "side" | "tif" | "size" | "price" | "legs">,
): OrderAction {
  const main: OrderLeg = {
    asset: market.asset,
    isBuy: side === "buy",
    price,
    size,
    reduceOnly: false,
    type: { limit: TIME_IN_FORCE[tif] },
  }
  const triggers = legs.map((leg): OrderLeg => ({
    asset: market.asset,
    isBuy: side !== "buy",
    price: leg.price,
    size,
    reduceOnly: true,
    type: { trigger: { price: leg.trigger, kind: leg.kind } },
  }))
  return { type: "order", orders: [main, ...triggers], grouping: triggers.length === 0 ? "na" : "normalTpsl" }
}

/** What an order signs and records: the ledger row is the market's coin and the size in units of 10^-`sz_decimals`. */
export function lockedOrder({ sender, network, market, size, action }: OrderPlan): VenuePlan {
  const { units, scale } = decimalOf(size)
  const amount = (units * 10n ** BigInt(market.sz_decimals - scale)).toString()
  return {
    sender,
    network: network.key,
    action,
    ledger: { kind: ORDER_LEDGER_KIND, recipient: market.coin, token: null, amount },
  }
}

/**
 * The order the arguments mean, with every refusal that reads no price of the market: `tif` with a market order, then
 * the sender (a wallet with no key here is refused before the venue is asked anything), then the market, found in the
 * venue's listing (`not_found` for one it does not list, and a spot ticker that is not one exact match is refused with
 * candidates), a delisted market, legs on a spot pair, the steps of the size and of every price (each off-step value
 * refused with the valid ones on either side), a notional under 10, two equal triggers and, for a limit order, a
 * trigger that would fire at once against its limit price. What reads the market's prices is `checkOrderPrices`.
 */
export async function buildOrder(args: OrderArgs, { venue, runtime, stateDir }: VenueEnv): Promise<OrderPlan> {
  const { side, type } = args
  if (type === "market" && args.tif !== undefined) {
    throw refusal(
      "`tif` is for limit orders; a market order is an immediate-or-cancel limit order at its `price`, so leave `tif` out.",
    )
  }
  const sender = await resolveAccount(args.account, "evm", runtime, stateDir)
  const listed = await resolveListedMarket(venue, args.coin, args.dex)
  const { market } = listed
  if (market.kind === "perp" && market.delisted) {
    throw refusal(`${market.coin} is delisted on ${venue.network.name}; the venue takes no order on it.`)
  }
  if (market.kind === "spot" && (args.tp !== undefined || args.sl !== undefined)) {
    throw refusal("`tp` and `sl` are for perps: a spot pair has no position for a leg to close.")
  }
  const size = sizeOn(args.size, market)
  const price = priceOn("price", args.price, market)
  const triggers = triggersOf(args, market)
  const quote = await quoteTokenOf(venue, listed)
  const notional = multiply(size, price)
  if (compareDecimals(notional, MIN_NOTIONAL) < 0) {
    throw refusal(
      `The order is worth ${formatExact(notional)} ${quote} (\`size\` times \`price\`), under the venue's minimum of 10 ${quote}.`,
    )
  }
  if (type === "limit") {
    for (const { kind, trigger } of triggers) checkTriggerSide(side, kind, trigger, price, "limit `price`")
  }
  const tif: OrderTif = type === "market" ? "ioc" : (args.tif ?? "gtc")
  const legs = triggers.map(({ kind, trigger }) => ({
    kind,
    trigger: formatExact(trigger),
    price: formatExact(legPriceOf(side, trigger, market.price_decimals)),
  }))
  const figures = { side, tif, size: formatExact(size), price: formatExact(price), legs }
  return {
    network: venue.network,
    sender,
    market,
    path: marketPath(venue.network.key, market),
    quote,
    type,
    ...figures,
    notional: formatExact(notional),
    prices: {
      mid: listed.prices.mid === null ? null : decimalOf(listed.prices.mid),
      mark: listed.prices.mark === null ? null : decimalOf(listed.prices.mark),
    },
    action: actionOf(market, figures),
  }
}
