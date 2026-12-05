import { parseEvmAddress } from "../evm/address"
import { isoTimeMs } from "../time"
import { ANSWER } from "./listing.shared"
import { findBuilderDex } from "./listing.perps"
import { balancesView } from "./read.account.balances"
import { readBuilderStates, type BuilderDex } from "./read.account.dexs"
import { readFees } from "./read.account.fees"
import { modeView, notesOf, readRole } from "./read.account.identity"
import { attempt, needed, reasonOf, type Outcome } from "./read.account.outcome"
import { capPositions, perpView, readPerpState, type DexRef } from "./read.account.perps"
import {
  MAX_BALANCES,
  MAX_BUILDER_DEXS,
  MAX_DEXS_NAMED,
  MAX_POSITIONS,
  type AccountResult,
  type DexNotRead,
} from "./read.account.schema"
import { cutText, echoText } from "./text"
import { spotStateAnswer, userAbstractionAnswer, type PerpStateAnswer } from "./venue.account"
import { perpDexsAnswer, type PerpDexAnswer } from "./venue.dexs"
import type { Venue } from "./venue"

/** The arguments `account` takes besides the network, as the tool checked their shapes. */
export type AccountParams = { address: string; dex?: string }

const OWN_DEX: DexRef = { index: 0, name: null }

const NEVER_READ =
  "Staking, vaults and sub-accounts are not read by this method: it reads the address's own role, fee rates, spot balances and perp state."

/** The builder dexs of `perpDexs` with their places; two dexs of one name cannot be told apart, so that is unexpected. */
function builderDexs(venue: Venue, dexs: readonly (PerpDexAnswer | null)[]): BuilderDex[] {
  const builders = dexs.flatMap((dex, index) => (dex === null ? [] : [{ index, name: dex.name }]))
  if (new Set(builders.map(({ name }) => name)).size !== builders.length) throw venue.unexpected(ANSWER.dexs)
  return builders
}

function failedPart(part: string, outcome: Outcome<unknown>): string[] {
  return outcome.ok ? [] : [`${part} was not read (${reasonOf(outcome.error)}), so it is null.`]
}

/** What a call left unread, besides what it never reads: the failed parts and the dexs it did not ask. */
function notRead(parts: {
  role: Outcome<unknown>
  fees: Outcome<unknown>
  failed: readonly DexNotRead[]
  unasked: number
  only: string | undefined
}): string[] {
  const { failed, unasked, only } = parts
  return [
    NEVER_READ,
    ...failedPart("The address's role (`role`)", parts.role),
    ...failedPart("The address's fee rates (`fees`)", parts.fees),
    ...(failed.length > 0
      ? [
          `The perp state of ${failed.length} builder dex${failed.length === 1 ? "" : "s"} was not read (see \`dexs_not_read\`), so positions there, if any, are missing.`,
        ]
      : []),
    ...(unasked > 0
      ? [
          `${unasked} builder dex${unasked === 1 ? " was" : "s were"} not asked, since a call reads at most ${MAX_BUILDER_DEXS} (see \`dexs_not_asked\`); \`dex\` reads one by name, and any of them may hold positions this result does not show.`,
        ]
      : []),
    ...(only === undefined
      ? []
      : [
          `Only the builder dex "${echoText(only)}" was read beside the venue's own: other builder dexs were not asked.`,
        ]),
  ]
}

/**
 * One address's account on the venue: what the address is (`userRole`), how it keeps its balances (`userAbstraction`),
 * its fee rates (`userFees`), its spot balances and the perp state of each dex, from requests made together and then,
 * for the builder dexs, a few at a time (at most {@link MAX_BUILDER_DEXS} dexs a call, in the venue's order; the count
 * and the first names of the rest are given). With `dex` only that builder dex is read beside the own dex, found in
 * `perpDexs` first.
 *
 * The abstraction, the spot state, `perpDexs` and the own dex's state are needed: a failure of one fails the call. The
 * role, the fees and each builder dex's state may fail on their own, and the result then says so (`role` or `fees` null,
 * the dex in `dexs_not_read`, and `not_read`), never reading the part as empty. A unified account's dex account value
 * and withdrawable are not given, since the venue keeps one balance for it, the spot balances. A cancellation throws.
 */
export async function readAccount(venue: Venue, params: AccountParams): Promise<AccountResult> {
  const address = parseEvmAddress(params.address)
  const user = address.toLowerCase()
  const [role, abstraction, fees, spot, perpDexs, ownState] = await Promise.all([
    attempt(readRole(venue, user)),
    attempt(venue.info({ type: "userAbstraction", user }, userAbstractionAnswer, ANSWER.mode)),
    attempt(readFees(venue, user)),
    attempt(venue.info({ type: "spotClearinghouseState", user }, spotStateAnswer, ANSWER.balances)),
    attempt(venue.info({ type: "perpDexs" }, perpDexsAnswer, ANSWER.dexs)),
    attempt(readPerpState(venue, user, null)),
  ])
  const mode = modeView(needed(abstraction))
  const { balances } = needed(spot)
  const dexs = needed(perpDexs)
  const own = needed(ownState)

  const builders = builderDexs(venue, dexs)
  const only = params.dex
  const onlyIndex = only === undefined ? null : findBuilderDex(venue, dexs, only)
  const asked =
    onlyIndex === null ? builders.slice(0, MAX_BUILDER_DEXS) : builders.filter(({ index }) => index === onlyIndex)
  const unasked = onlyIndex === null ? builders.slice(MAX_BUILDER_DEXS) : []
  const reads = await readBuilderStates(venue, user, asked)

  const states: { dex: DexRef; state: PerpStateAnswer }[] = [{ dex: OWN_DEX, state: own }]
  const failed: DexNotRead[] = []
  for (const { dex, state } of reads) {
    if (state.ok) states.push({ dex, state: state.value })
    else failed.push({ name: cutText(dex.name), reason: reasonOf(state.error) })
  }
  const entries = states.flatMap(({ dex, state }) => perpView(dex, state, mode.unified) ?? [])
  const { perps, omitted } = capPositions(entries, MAX_POSITIONS)
  const roleView = role.ok ? role.value : null

  return {
    network: venue.network.key,
    address,
    time: isoTimeMs(own.time),
    role: roleView,
    mode,
    notes: notesOf(roleView, mode),
    fees: fees.ok ? fees.value : null,
    ...balancesView(balances, MAX_BALANCES),
    perps,
    positions_omitted: omitted,
    dexs_read: states.length,
    dexs_empty: states.length - entries.length,
    dexs_not_read: failed.slice(0, MAX_DEXS_NAMED),
    dexs_not_read_omitted: Math.max(0, failed.length - MAX_DEXS_NAMED),
    dexs_not_asked: { count: unasked.length, names: unasked.slice(0, MAX_DEXS_NAMED).map(({ name }) => cutText(name)) },
    not_read: notRead({ role, fees, failed, unasked: unasked.length, only }),
  }
}
