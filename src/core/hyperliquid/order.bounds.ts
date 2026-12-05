import type { CallMeasure, ToolBounds, ToolContext } from "../tool"
import { ceilToNumber } from "../write/bounds"
import { add, ceilWhole, type Decimal } from "./decimal"
import { marketBound } from "./market.bound"
import { buildOrder } from "./order.build"
import { orderWorth, readHeldExposure, readLeverage } from "./order.exposure"
import type { OrderArgs } from "./order.schema"
import type { VenueDeps } from "./venue"
import { venueEnv } from "./write"

/** The leverage a spot order is measured as: it borrows nothing. */
const SPOT_LEVERAGE = 1

/**
 * What a spot order's `exposure` is measured as: finite, so the measure has its shape, and past any bound a grant
 * would set.
 */
const SPOT_EXPOSURE = Number.MAX_SAFE_INTEGER

/** What a grant over `web3_hyperliquid_order` can limit beyond its targets, rate and expiry. */
export const ORDER_BOUNDS: ToolBounds = {
  market: marketBound("an order"),
  notional: {
    kind: "max",
    description:
      "The most an order may cost, in whole units of the token its market settles in (USDC for most perps, the dex's collateral token for a builder dex's, the pair's quote token for spot): its size times the higher of its price and the market's, rounded up. Nothing is converted between tokens.",
  },
  leverage: {
    kind: "max",
    description:
      "The highest leverage the wallet may have set on the market the order is on, cross or isolated, read from the venue when the grant is checked; a spot order counts as 1.",
  },
  exposure: {
    kind: "max",
    description:
      "The most the wallet may hold on the order's dex once this order is placed, in whole units of the dex's collateral token: its positions' value, its open orders that are not reduce-only, and the order itself, whoever opened them, read from the venue when the grant is checked. A spot order fits no grant that sets it.",
  },
}

function whole(value: Decimal): number {
  return ceilToNumber(ceilWhole(value))
}

/**
 * This order's value for each bound of `ORDER_BOUNDS`. The order is built as `execute` builds it, so a call the gate
 * refuses has no measure; the market's prices come from that same listing. A perp's leverage and the account's
 * holdings on its dex are read from the venue, and any read that fails is thrown, which leaves the call with no
 * measure. A spot order is measured with no read: leverage 1, and an exposure no bound covers. A leg adds nothing,
 * since it is reduce-only.
 */
export async function measureOrder(args: OrderArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallMeasure> {
  const env = venueEnv(args.network, ctx, deps)
  const plan = await buildOrder(args, env)
  const worth = orderWorth(plan)
  const { market, path } = plan
  if (market.kind === "spot") {
    return { market: path, notional: whole(worth), leverage: SPOT_LEVERAGE, exposure: SPOT_EXPOSURE }
  }
  const user = plan.sender.address.toLowerCase()
  const [leverage, held] = await Promise.all([
    readLeverage(env.venue, user, market.coin),
    readHeldExposure(env.venue, user, market.dex.name),
  ])
  return { market: path, notional: whole(worth), leverage, exposure: whole(add(held, worth)) }
}
