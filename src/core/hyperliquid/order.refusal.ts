import { isToolError, ToolError } from "../errors"

/** A refusal of what the call asks for, before anything is signed or posted. */
export function refusal(message: string): ToolError {
  return new ToolError("invalid_argument", message)
}

/** The refusal of a delisted perp `coin` on the network called `networkName`. */
export function delistedRefusal(coin: string, networkName: string): ToolError {
  return refusal(`${coin} is delisted on ${networkName}; the venue takes no order on it.`)
}

/**
 * What a refusal that arrives after the call's own checks passed means: the market moved since. `error` is returned as
 * it is unless it is one of the checks that read the market (`invalid_argument`, or `not_found` for a market the
 * listing no longer holds), which become `stale`: the arguments were fine when the order was checked, so the market
 * is what changed, and nothing was posted.
 */
export function movedMarket(error: unknown): unknown {
  if (!isToolError(error) || (error.code !== "invalid_argument" && error.code !== "not_found")) return error
  return new ToolError(
    "stale",
    `The market moved after the order was checked, and it no longer passes: ${error.message} Nothing was posted.`,
  )
}
