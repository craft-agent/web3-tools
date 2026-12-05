import { resolveAccount } from "../signer/accounts"
import { requestOf } from "./move.request"
import type { MoveArgs } from "./move.schema"
import { buildSend } from "./move.send"
import { buildTransfer } from "./move.transfer"
import { buildWithdraw } from "./move.withdraw"
import type { MoveEnv, MovePlan } from "./move.plan"

/**
 * The move the arguments mean, with every refusal that needs no answer from the person, in the order that asks the
 * least first: the arguments that do not go with the kind, then the sender (a wallet with no key here is refused before
 * the venue is asked anything), then what the kind checks (see `buildWithdraw`, `buildSend` and `buildTransfer`): the
 * destination, the amount's decimals, the fee, the token and the balances. The account's mode, which decides the
 * action, is read with them. Nothing is signed or posted.
 */
export async function buildMove(args: MoveArgs, env: MoveEnv): Promise<MovePlan> {
  const request = requestOf(args)
  const sender = await resolveAccount(args.account, "evm", env.runtime, env.stateDir)
  const base = { env, sender, user: sender.address.toLowerCase() }
  if (request.kind === "withdraw") return buildWithdraw(request, base)
  return request.kind === "send" ? buildSend(request, base) : buildTransfer(request, base)
}
