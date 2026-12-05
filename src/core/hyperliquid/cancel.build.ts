import type { HyperliquidNetwork } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { resolveAccount } from "../signer/accounts"
import type { WriteSender } from "../write/types"
import type { L1Action } from "./action"
import type { CancelArgs } from "./cancel.schema"
import { marketPath } from "./market.path"
import { resolveMarket, type ResolvedMarket } from "./resolve"
import type { VenueEnv, VenuePlan } from "./write.driver"

/** The orders a cancel names, all by the venue's id or all by the client's: the two are never mixed in a call. */
export type CancelKeys = { by: "oid"; ids: readonly number[] } | { by: "cloid"; ids: readonly string[] }

/** Everything a cancel is, resolved once: the one action `describe`, `gate` and `execute` all mean. */
export type CancelPlan = {
  network: HyperliquidNetwork
  sender: WriteSender
  market: ResolvedMarket
  /** The path of the market a grant's `market` bound is measured as. */
  path: string
  keys: CancelKeys
  /** The action to sign: `cancel` for ids, `cancelByCloid` for client ids, each for the market's asset, in the order given. */
  action: L1Action
}

function refusal(message: string): ToolError {
  return new ToolError("invalid_argument", message)
}

/** The ids `args` name, which are one of `oids` and `cloids`, with none given twice; anything else is `invalid_argument`. */
export function cancelKeysOf({ oids, cloids }: CancelArgs): CancelKeys {
  if ((oids === undefined) === (cloids === undefined)) {
    throw refusal("Give exactly one of `oids` and `cloids`.")
  }
  const keys: CancelKeys = oids === undefined ? { by: "cloid", ids: cloids ?? [] } : { by: "oid", ids: oids }
  if (new Set<unknown>(keys.ids).size !== keys.ids.length) {
    throw refusal(`\`${keys.by}s\` names an order twice; name each once.`)
  }
  return keys
}

/** The action that cancels `keys` on the asset `asset`. */
function actionOf(asset: number, keys: CancelKeys): L1Action {
  return keys.by === "oid"
    ? { type: "cancel", cancels: keys.ids.map((oid) => ({ asset, oid })) }
    : { type: "cancelByCloid", cancels: keys.ids.map((cloid) => ({ asset, cloid })) }
}

/** What a cancel signs and records, as the part every venue write shares: a row for the market, with nothing moved. */
export function lockedCancel({ sender, network, market, action }: CancelPlan): VenuePlan {
  return {
    sender,
    network: network.key,
    action,
    ledger: { kind: "cancel", recipient: market.coin, token: null, amount: "0" },
  }
}

/**
 * The cancel the arguments mean. The ids come first, then the sender (a wallet with no key here is refused before
 * the venue is asked anything), then the market, found in the venue's listing: one it does not list is `not_found`,
 * and a spot ticker that is not one exact match is refused with candidates. No order is looked up: the venue's answer
 * for each is the result.
 */
export async function buildCancel(args: CancelArgs, { venue, runtime, stateDir }: VenueEnv): Promise<CancelPlan> {
  const keys = cancelKeysOf(args)
  const sender = await resolveAccount(args.account, "evm", runtime, stateDir)
  const market = await resolveMarket(venue, args.coin, args.dex)
  const { network } = venue
  return {
    network,
    sender,
    market,
    path: marketPath(network.key, market),
    keys,
    action: actionOf(market.asset, keys),
  }
}
