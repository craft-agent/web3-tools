import type { CallMeasure, ToolBounds, ToolContext } from "../tool"
import { ceilToNumber, PATH_SEPARATOR } from "../write/bounds"
import { decimalOf } from "./venue.decimal"
import { USDC_NAME, USDC_TOKEN_INDEX } from "./listing.tokens"
import { buildMove } from "./move.build"
import { moveEnv, type MovePlan } from "./move.plan"
import type { MoveArgs } from "./move.schema"
import { wholeUnits } from "./order.exposure"
import type { VenueDeps } from "./venue"
import { MOVE_KINDS } from "./write.moves"

/** What a grant over `web3_hyperliquid_move` can limit beyond its targets, rate and expiry. */
export const MOVE_BOUNDS: ToolBounds = {
  kind: {
    kind: "oneOf",
    values: MOVE_KINDS,
    description:
      "The kinds of move allowed: `withdraw` to an EVM chain, `send` to another Hyperliquid account, `transfer` between the account's own spot and perp balances.",
  },
  recipient: {
    kind: "prefix",
    separator: PATH_SEPARATOR,
    description:
      "Where funds may go, in lower case: <chain key>/<address> for a withdrawal, <network>/<address> for a send, or <network>/self for a transfer, which stays in the account. <chain key> or <network> alone covers every address there.",
  },
  token: {
    kind: "prefix",
    separator: PATH_SEPARATOR,
    description:
      "The tokens a move may be of, an open set matched exactly: `USDC` (a withdrawal, a transfer and a send of USDC), or a spot token's id, `0x` and 32 lower case hex digits.",
  },
  amount: {
    kind: "max",
    description: "The most a move may move, in whole units of its token (USDC, or the token sent), rounded up.",
  },
  max_fee: {
    kind: "max",
    description:
      "The highest max_fee a withdrawal may give, in USDC's smallest unit (6 decimals); 0 for a send and a transfer, which take none.",
  },
}

/** Where the funds of a move go as a path: the chain and the recipient, the network and the recipient, or the account itself. */
function recipientPath({ move, network }: MovePlan): string {
  if (move.kind === "withdraw") return `${move.chain.key}${PATH_SEPARATOR}${move.recipient.toLowerCase()}`
  if (move.kind === "send") return `${network.key}${PATH_SEPARATOR}${move.recipient.toLowerCase()}`
  return `${network.key}${PATH_SEPARATOR}self`
}

/** The token of a move as a bound names it: USDC, or the id of the token sent. */
function tokenPath({ move }: MovePlan): string {
  if (move.kind !== "send" || move.token.index === USDC_TOKEN_INDEX) return USDC_NAME
  return move.token.tokenId
}

/**
 * This move's value for each bound of `MOVE_BOUNDS`. The move is built as `execute` builds it, so a call the gate
 * refuses has no measure, and nothing is read beyond what the build reads. `amount` is in whole units of the token,
 * rounded up, and `max_fee` is the call's for a withdrawal and 0 for the other kinds.
 */
export async function measureMove(args: MoveArgs, ctx: ToolContext, deps: VenueDeps): Promise<CallMeasure> {
  const plan = await buildMove(args, moveEnv(args.network, ctx, deps))
  const { move } = plan
  return {
    kind: move.kind,
    recipient: recipientPath(plan),
    token: tokenPath(plan),
    amount: wholeUnits(decimalOf(move.amount)),
    max_fee: move.kind === "withdraw" ? ceilToNumber(move.maxFee) : 0,
  }
}
