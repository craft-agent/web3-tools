import { formatAmount } from "../amount"
import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { resolveAccount } from "../signer/accounts"
import type { WriteSender } from "../write/types"
import type { L1Action } from "./action"
import { formatExact } from "./decimal"
import type { LeverageArgs, LeverageKind, LeverageMode, MarginDirection } from "./leverage.schema"
import { ISOLATED_ONLY_MARGIN_MODES, STRICT_ISOLATED_MARGIN_MODE } from "./listing.perps"
import { marketPath } from "./market.path"
import { refusal } from "./order.refusal"
import { quoteTokenOf } from "./order.quote"
import { trimDecimal } from "./order.step"
import { readPerpState } from "./read.account.perps"
import { resolveListedMarket, type ListedMarket, type PerpLimits, type ResolvedPerp } from "./resolve"
import { decimalOf } from "./venue.decimal"
import type { Venue } from "./venue"
import type { VenueEnv, VenuePlan } from "./write.driver"

/** The kind of the ledger row a margin change leaves, which an unanswered one holds the next with. */
export const MARGIN_LEDGER_KIND = "margin" satisfies LeverageKind

/** The decimals of an amount of margin: the venue counts it in millionths of the collateral token. */
const MARGIN_DECIMALS = 6

/** The largest amount of margin, in millionths, that the action carries exactly: it is a JSON number. */
const MAX_MILLIONTHS = BigInt(Number.MAX_SAFE_INTEGER)

/** The actions this tool signs. */
export type LeverageAction = Extract<L1Action, { type: "updateLeverage" | "updateIsolatedMargin" }>

/** A leverage set on a market: a whole number and the mode it is set in. */
export type LeverageSetting = { kind: "leverage"; leverage: number; mode: LeverageMode }

/** Margin moved into or out of a position: the amount as the call wrote it, without trailing zeros, in millionths, and the name of the collateral token it is in. */
export type MarginChange = {
  kind: "margin"
  amount: string
  millionths: bigint
  direction: MarginDirection
  token: string
}

/** Everything a leverage or margin change is, resolved once: the one action `describe`, `gate` and `execute` all mean. */
export type LeveragePlan = {
  network: HyperliquidNetwork
  sender: WriteSender
  market: ResolvedPerp
  /** The path of the market a grant's `market` bound is measured as. */
  path: string
  change: LeverageSetting | MarginChange
  action: LeverageAction
}

/** What the arguments ask for, once each kind has what it needs and nothing else. */
type Request = LeverageSetting | Pick<MarginChange, "kind" | "amount" | "direction">

/** The perp a change is on, as its listing gave it. */
type ListedPerp = { listed: ListedMarket; market: ResolvedPerp; limits: PerpLimits }

/** The arguments as a request; one that does not go with its kind (a field the kind does not take, or one it needs left out) is refused. */
function requestOf({ kind, leverage, mode, amount, direction }: LeverageArgs): Request {
  if (kind === "leverage") {
    if (amount !== undefined || direction !== undefined) {
      throw refusal(
        "`amount` and `direction` are for a `margin` change; a `leverage` change takes a `leverage` and a `mode`, so leave them out.",
      )
    }
    if (leverage === undefined || mode === undefined) {
      throw refusal("A `leverage` change needs a `leverage` and a `mode`.")
    }
    return { kind, leverage, mode }
  }
  if (leverage !== undefined || mode !== undefined) {
    throw refusal(
      "`leverage` and `mode` are for a `leverage` change; a `margin` change takes an `amount` and a `direction`, so leave them out.",
    )
  }
  if (amount === undefined || direction === undefined) {
    throw refusal("A `margin` change needs an `amount` and a `direction`.")
  }
  return { kind, amount, direction }
}

/** The amount `text` of margin without trailing zeros and in millionths; zero, one with more than 6 decimals and one too large to carry exactly are refused, never rounded. */
function marginAmount(text: string): { amount: string; millionths: bigint } {
  const value = trimDecimal(decimalOf(text))
  if (value.units === 0n) throw refusal("`amount` must be more than 0.")
  if (value.scale > MARGIN_DECIMALS) {
    throw refusal(
      `The \`amount\` ${text} has more than the ${MARGIN_DECIMALS} decimals margin takes, and it is never rounded.`,
    )
  }
  const millionths = value.units * 10n ** BigInt(MARGIN_DECIMALS - value.scale)
  if (millionths > MAX_MILLIONTHS) {
    throw refusal(
      `The \`amount\` ${text} is more than a margin change carries, which is at most ${formatAmount(MAX_MILLIONTHS, MARGIN_DECIMALS)}.`,
    )
  }
  return { amount: formatExact(value), millionths }
}

/** The leverage set, refused above the market's maximum (naming it) and, in cross, on a market that is isolated only. */
function leverageSetting(
  { leverage, mode }: LeverageSetting,
  { market, limits }: ListedPerp,
  venue: Venue,
): LeverageSetting {
  const { coin } = market
  if (leverage > limits.maxLeverage) {
    throw refusal(
      `A leverage of ${leverage}x is more than ${coin} takes on ${venue.network.name}, whose maximum is ${limits.maxLeverage}x.`,
    )
  }
  if (mode === "cross" && ISOLATED_ONLY_MARGIN_MODES.includes(limits.marginMode)) {
    throw refusal(
      `${coin} is isolated only on ${venue.network.name}, so it takes no cross leverage; set \`mode\` to \`isolated\`.`,
    )
  }
  return { kind: "leverage", leverage, mode }
}

/** Refuses a sender that holds no position in the market as the venue lists it now, or one that is not isolated: a cross position has no margin of its own. */
async function checkIsolatedPosition(venue: Venue, sender: WriteSender, { coin, dex }: ResolvedPerp): Promise<void> {
  const state = await readPerpState(venue, sender.address.toLowerCase(), dex.name)
  const held = state.assetPositions.find(({ position }) => position.coin === coin)
  if (!held) {
    throw refusal(
      `${sender.address} holds no position in ${coin} on ${venue.network.name}, so it has no isolated margin to change.`,
    )
  }
  if (held.position.leverage.type !== "isolated") {
    throw refusal(
      `The position in ${coin} on ${venue.network.name} is a cross one, which has no margin of its own to add or remove; only an isolated position has.`,
    )
  }
}

/**
 * The margin moved, refused for an amount off its 6 decimals, a removal on a market whose margin cannot be removed
 * and, against the position the sender holds now, none held or one that is not isolated.
 */
async function marginChange(
  { amount, direction }: Extract<Request, { kind: "margin" }>,
  perp: ListedPerp,
  venue: Venue,
  sender: WriteSender,
): Promise<MarginChange> {
  const { market, limits, listed } = perp
  const exact = marginAmount(amount)
  if (direction === "remove" && limits.marginMode === STRICT_ISOLATED_MARGIN_MODE) {
    throw refusal(
      `${market.coin} is strict isolated on ${venue.network.name}, whose margin cannot be removed once added; \`direction\` can only be \`add\`.`,
    )
  }
  await checkIsolatedPosition(venue, sender, market)
  return { kind: "margin", ...exact, direction, token: await quoteTokenOf(venue, listed) }
}

/** The action a change signs: the leverage and mode on the market's asset, or the margin in millionths, negative when it is removed. */
function actionOf({ asset }: ResolvedPerp, change: LeverageSetting | MarginChange): LeverageAction {
  if (change.kind === "leverage") {
    return { type: "updateLeverage", asset, isCross: change.mode === "cross", leverage: change.leverage }
  }
  const { millionths, direction } = change
  return { type: "updateIsolatedMargin", asset, ntli: Number(direction === "add" ? millionths : -millionths) }
}

/** What a change signs and records: the ledger row is of the call's kind, with the market's coin and the leverage, or the margin in millionths, in digits. */
export function lockedLeverage({ sender, network, market, change, action }: LeveragePlan): VenuePlan {
  const amount = action.type === "updateLeverage" ? action.leverage : Math.abs(action.ntli)
  return {
    sender,
    network: network.key,
    action,
    ledger: { kind: change.kind, recipient: market.coin, token: null, amount: String(amount) },
  }
}

/**
 * The change the arguments mean, with every refusal that needs no answer from the person: the arguments that do not go
 * with the kind, then the sender (a wallet with no key here is refused before the venue is asked anything), then the
 * market, found in the venue's listing (`not_found` for one it does not list), a spot pair or a delisted perp and, for
 * a leverage, one above the market's maximum or in cross on a market that is isolated only. For margin, an amount off
 * its 6 decimals and, against the position the wallet holds on the venue now, none held, one that is not isolated and
 * a removal on a market whose margin cannot be removed. A leverage change reads no account.
 */
export async function buildLeverage(args: LeverageArgs, { venue, runtime, stateDir }: VenueEnv): Promise<LeveragePlan> {
  const request = requestOf(args)
  const sender = await resolveAccount(args.account, "evm", runtime, stateDir)
  const listed = await resolveListedMarket(venue, args.coin, args.dex)
  const { market, limits } = listed
  if (market.kind === "spot" || limits === null) {
    throw refusal(`${market.coin} is a spot pair, which has no leverage or margin to change; \`coin\` must be a perp.`)
  }
  if (market.delisted) {
    throw refusal(
      `${market.coin} is delisted on ${venue.network.name}; a delisted perp takes no leverage or margin change.`,
    )
  }
  const perp: ListedPerp = { listed, market, limits }
  const change =
    request.kind === "leverage"
      ? leverageSetting(request, perp, venue)
      : await marginChange(request, perp, venue, sender)
  return {
    network: venue.network,
    sender,
    market,
    path: marketPath(venue.network.key, market),
    change,
    action: actionOf(market, change),
  }
}
