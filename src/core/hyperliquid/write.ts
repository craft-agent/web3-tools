import { hyperliquidNetwork } from "../chains/hyperliquid"
import type { LedgerRow } from "../ledger/store"
import { requireRuntime } from "../runtime"
import { confirmWrite, type ToolContext, type ToolSpec } from "../tool"
import { writeUnderLock } from "../write/pipeline"
import type { WriteRequest } from "../write/run"
import { SEND_SUBJECT } from "../write/types"
import type { ExchangeAnswer } from "./exchange.answer"
import {
  NOT_HELD,
  venueDriver,
  type Hold,
  type Posted,
  type VenueEnv,
  type VenueOutcome,
  type VenuePlan,
} from "./write.driver"
import { Venue, type VenueDeps } from "./venue"

/**
 * What a venue write came to: its ledger row as the ledger holds it once settled, how the venue answered
 * (`unknown` when nothing readable came back, which is no error: the action may have been taken) and what it said,
 * `null` when there is no answer to read.
 */
export type VenueWriteResult = { row: LedgerRow; outcome: VenueOutcome; answer: ExchangeAnswer | null }

/**
 * The venue of the network `networkKey` names and the call's runtime and state directory; the venue's calls are
 * cancelled with the call, and its clock is `deps.now`, else the runtime's. `invalid_argument` for a network that is
 * not in the table, `internal_error` when the call lacks a runtime or an absolute state directory.
 */
export function venueEnv(networkKey: string, ctx: ToolContext, deps: VenueDeps): VenueEnv {
  const { runtime, stateDir } = requireRuntime(ctx, SEND_SUBJECT)
  const venue = new Venue(hyperliquidNetwork(networkKey), { ...deps, now: deps.now ?? runtime.now, signal: ctx.signal })
  return { venue, runtime, stateDir }
}

/**
 * The path every write to the venue takes once its plan is built and its refusals are past: asks the person where
 * the tool's class needs it, then signs and posts the action under the ledger's lock, once. There is no landing to
 * wait for: the venue's answer is the outcome. A request it did not take up and an answer of `err` are thrown;
 * anything the venue took, or that left no readable answer, is returned. Nothing after the row is written throws.
 * `hold` is what an earlier action of the sender that got no answer does to this write (see `venueDriver`): an
 * order's is held by orders, a margin change's by margin changes, a move's by moves, a cancel's by nothing.
 */
export async function runVenueWrite(
  spec: Pick<ToolSpec, "id" | "class">,
  ctx: ToolContext,
  env: VenueEnv,
  { prompt, confirmed, rebuild }: WriteRequest<VenuePlan>,
  hold: Hold = NOT_HELD,
): Promise<VenueWriteResult> {
  await confirmWrite(spec, ctx, prompt)
  const posted: Posted = { row: undefined, outcome: "unknown", answer: null }
  const { row, refusal } = await writeUnderLock(confirmed, rebuild, venueDriver(env, posted, hold), env, ctx)
  if (refusal) throw refusal
  return { row: posted.row ?? row, outcome: posted.outcome, answer: posted.answer }
}
