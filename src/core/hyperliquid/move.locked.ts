import { ToolError } from "../errors"
import type { Rebuild } from "../write/pipeline"
import { buildMove } from "./move.build"
import { lockedMove, type MoveEnv, type MovePlan } from "./move.plan"
import type { MoveArgs } from "./move.schema"
import { movedMarket } from "./order.refusal"
import type { VenuePlan } from "./write.driver"

/** Whether the move opens an account at its destination, which a send's cost and prompt hold but its signed action does not. */
function opensAccount({ move }: MovePlan): boolean {
  return move.kind === "send" && move.opens !== null
}

/**
 * Makes the move again under the ledger's lock, as the venue stands now: the account's mode, its balances, the
 * recipient's account and Circle's fee are read again. Anything that no longer passes there passed a moment ago in this
 * same call, so it is what the call relied on that moved, a fee above `max_fee` included: `stale`, and nothing is
 * posted. A mode that changed changes the action, which the approval pins, and a recipient that got an account (or
 * lost one) changes what the prompt shows, which is checked here.
 */
export function rebuildMove(args: MoveArgs, env: MoveEnv, shown: MovePlan): Rebuild<VenuePlan> {
  return async () => {
    const plan = await buildMove(args, env).catch((error: unknown) => {
      throw movedMarket(error)
    })
    return {
      plan: lockedMove(plan),
      check: async () => {
        if (opensAccount(plan) !== opensAccount(shown)) {
          throw new ToolError(
            "stale",
            "Whether the recipient's account has to be opened changed, and with it what the move costs and the prompt shows. Nothing was posted.",
          )
        }
      },
    }
  }
}
