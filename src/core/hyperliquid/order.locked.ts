import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import type { Rebuild } from "../write/pipeline"
import type { WriteSender } from "../write/types"
import type { L1Action } from "./action"
import { effectOf } from "./effect"
import { movedMarket } from "./order.refusal"
import type { ResolvedMarket } from "./resolve"
import { decimalOf } from "./venue.decimal"
import type { VenuePlan } from "./write.driver"

/** What a plan of an order action holds that the ledger row and the locked path need. */
type LockedPlan = {
  sender: WriteSender
  network: HyperliquidNetwork
  market: ResolvedMarket
  size: string
  action: L1Action
}

/**
 * What an order action signs and records, as a row of the ledger's kind `kind`: the market's coin and the size in
 * units of 10^-`sz_decimals`.
 */
export function lockedPlan({ sender, network, market, size, action }: LockedPlan, kind: string): VenuePlan {
  const { units, scale } = decimalOf(size)
  const amount = (units * 10n ** BigInt(market.sz_decimals - scale)).toString()
  return { sender, network: network.key, action, ledger: { kind, recipient: market.coin, token: null, amount } }
}

/**
 * Makes the write again under the ledger's lock, as the venue lists the market now. Anything that no longer passes
 * there passed a moment ago in this same call, so it is the market that moved: `stale`, and nothing is posted. The
 * effect must still be the one the prompt showed, and `checkPrices` holds the refusals that read the market's prices.
 */
export function rebuildLocked<Plan extends Pick<LockedPlan, "action">>(
  build: () => Promise<Plan>,
  locked: (plan: Plan) => VenuePlan,
  shown: Plan,
  checkPrices: (plan: Plan) => void,
): Rebuild<VenuePlan> {
  return async () => {
    const plan = await build().catch((error: unknown) => {
      throw movedMarket(error)
    })
    return {
      plan: locked(plan),
      check: async () => {
        if (effectOf(plan.action) !== effectOf(shown.action)) {
          throw new ToolError("stale", "What the order does to the account's exposure changed. Nothing was posted.")
        }
        try {
          checkPrices(plan)
        } catch (error) {
          throw movedMarket(error)
        }
      },
    }
  }
}
