import type { ToolContext } from "../tool"
import { gateLedger } from "../write/gate"
import { buildMove } from "./move.build"
import { moveEnv } from "./move.plan"
import type { MoveArgs } from "./move.schema"
import type { VenueDeps } from "./venue"

/**
 * Every refusal that needs no answer from the person, before anyone is asked: an argument that does not go with the
 * kind, a sender with no key here, the chain and recipient, the amount's decimals, a fee above `max_fee` or one the
 * amount does not exceed, a token the listing does not hold, a mode that leaves nothing to transfer, the balances,
 * and, for a withdrawal and a send, which count as sends, `sends_per_hour`. An earlier move that got no answer refuses
 * nothing: the next one takes its nonce over. Nothing is signed or posted.
 */
export async function gateMove(args: MoveArgs, ctx: ToolContext, deps: VenueDeps): Promise<void> {
  const env = moveEnv(args.network, ctx, deps)
  const { sender, move, network } = await buildMove(args, env)
  if (move.kind === "transfer") return
  await gateLedger(env, ctx, { family: "hyperliquid", chain: network.key, sender: sender.address }, async () => {})
}
