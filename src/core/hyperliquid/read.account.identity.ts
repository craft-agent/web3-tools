import { ANSWER, checksummed } from "./listing.shared"
import type { AccountResult, RoleView } from "./read.account.schema"
import { cutText } from "./text"
import { userRoleAnswer, type UserRoleAnswer } from "./venue.account"
import type { Venue } from "./venue"

/** The venue's words for a role, and how a result words them; a word not here is the venue's own, cut. */
const ROLE_KINDS: ReadonlyMap<string, string> = new Map([
  ["user", "user"],
  ["vault", "vault"],
  ["subAccount", "sub_account"],
  ["agent", "agent"],
  ["missing", "missing"],
])

/** The venue's words for how an account keeps its balances, and how a result words them. */
const MODE_VALUES: ReadonlyMap<string, string> = new Map([
  ["default", "default"],
  ["disabled", "disabled"],
  ["unifiedAccount", "unified_account"],
  ["portfolioMargin", "portfolio_margin"],
  ["dexAbstraction", "dex_abstraction"],
])

/** The venue's words for the modes in which it keeps one balance for spot and every perp dex. */
const UNIFIED_MODES: ReadonlySet<string> = new Set(["unifiedAccount", "portfolioMargin"])

const MISSING_NOTE =
  "The venue has never seen this address, and it answers zeros and empty lists for any address it has not seen."

const AGENT_NOTE =
  "This is an agent wallet: it signs for another account and holds nothing, so every read of it is empty. The account it signs for (`role.user`) is the one to read."

const UNIFIED_NOTE =
  "This account is unified: the venue keeps one balance per asset for spot and every perp dex, which are the spot `balances`; no dex's account value or withdrawable is given, while its positions and margin used are."

/** The role the answer names; a sub-account without its master and an agent without its account are unexpected. */
function roleView(venue: Venue, answer: UserRoleAnswer): RoleView {
  const kind = ROLE_KINDS.get(answer.role) ?? cutText(answer.role)
  const master = checksummed(answer.data?.master)
  const user = checksummed(answer.data?.user)
  if ((kind === "sub_account" && master === null) || (kind === "agent" && user === null)) {
    throw venue.unexpected(ANSWER.role)
  }
  return { kind, master, user }
}

/** What the address is to the venue (`userRole`); an answer that does not fit is unexpected. */
export async function readRole(venue: Venue, user: string): Promise<RoleView> {
  return roleView(venue, await venue.info({ type: "userRole", user }, userRoleAnswer, ANSWER.role))
}

/** How the account keeps its balances, from the venue's word (`userAbstraction`). */
export function modeView(word: string): AccountResult["mode"] {
  return { value: MODE_VALUES.get(word) ?? cutText(word), unified: UNIFIED_MODES.has(word) }
}

/** The sentences that apply to the account: what its role and its mode mean for the figures below. */
export function notesOf(role: RoleView | null, mode: AccountResult["mode"]): string[] {
  const notes: string[] = []
  if (role?.kind === "missing") notes.push(MISSING_NOTE)
  if (role?.kind === "agent") notes.push(AGENT_NOTE)
  if (mode.unified) notes.push(UNIFIED_NOTE)
  return notes
}
