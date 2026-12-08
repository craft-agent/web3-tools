import type { VerifiedLookup } from "./abi.sources.types"
import { unaskedWords } from "./abi.sources.words"
import type { ProxyInfo } from "./proxy"
import type { Guess } from "./read.contract.guess"
import { MAX_STATE, type StateReading } from "./read.contract.state"
import { PROXY_ROLES, type ControllerReading } from "./read.risk.controllers"

/** What a risk read cannot read from an EVM node, whatever the token. */
const ALWAYS_UNKNOWN = [
  "how concentrated the holders are (an EVM node lists no holders)",
  "whether it can be sold and what a trade costs (no trade is simulated)",
]

const VERIFIED_UNKNOWN = "what each function's code does beyond its name"

const ACCESS_CONTROL_UNKNOWN =
  "who holds the roles granted with grantRole (RoleGranted and RoleRevoked events are not read)"

/** What the unknowns are made of, beyond what is always unknown. */
export type UnknownsInput = {
  contract: VerifiedLookup
  implementation: VerifiedLookup | null
  /** Where the implementation is, for the lookup that names it. */
  implementationAddress: string | null
  verified: boolean
  reading: StateReading
  guess: Guess | undefined
  proxy: ProxyInfo | null
  /** Whether the beacon's owner was read as a role holder. */
  beaconOwnerRead: boolean
  held: ControllerReading
  /** What reading the token's own facts could not tell. */
  facts: readonly string[]
  accessControl: boolean
  /** The areas of the high powers the names suggest, which a holder of a role may call. */
  highAreas: readonly string[]
}

/**
 * What a lookup leaves unknown: sources that failed; a part that is not verified beside one that is, whose functions
 * are then not listed; and, where nothing is verified, a source that was not asked, which the code finding rests on.
 */
function lookupUnknown(subject: string, lookup: VerifiedLookup | null, verified: boolean): string[] {
  if (lookup?.status === "not_read") {
    const failures = lookup.failures.map(({ source, reason }) => `${source}: ${reason}`).join("; ")
    return [`the verified sources of the ${subject} could not be read (${failures})`]
  }
  if (lookup?.status !== "unverified") return []
  const unasked = unaskedWords(lookup)
  if (verified) return [`the ${subject} is not verified${unasked}: its functions are not listed`]
  return unasked === "" ? [] : [`the ${subject} is not verified${unasked}`]
}

function proxyUnknowns({ proxy, beaconOwnerRead }: UnknownsInput): string[] {
  if (proxy?.type === "eip1967_beacon" && !beaconOwnerRead) {
    return ["who controls the beacon (its owner() was not answered)"]
  }
  if (proxy !== null && proxy.type !== "eip1967_beacon" && proxy.type !== "eip1167" && (proxy.admin ?? null) === null) {
    return ["who may replace the code (the proxy has no admin set, so the implementation decides)"]
  }
  return []
}

/**
 * What was not read, as sentences: what an EVM node cannot say (holders, a trade's cost), what the verified code
 * does beyond its names, every lookup, state getter and role holder that failed or was left out, who holds a role
 * the names suggest, and who may call a high power when no role getter named a holder. A failed read is named here,
 * never read as an absent answer.
 */
export function unknownsOf(input: UnknownsInput): string[] {
  const { verified, reading, guess, held } = input
  const hasRoleHolder = held.controllers.some(({ role }) => !PROXY_ROLES.includes(role))
  return [
    ...ALWAYS_UNKNOWN,
    ...(verified ? [VERIFIED_UNKNOWN] : []),
    ...lookupUnknown("contract", input.contract, verified),
    ...lookupUnknown(`implementation ${input.implementationAddress}`, input.implementation, verified),
    ...(guess?.not_read ?? []),
    ...reading.state_unread.map(({ function: signature, reason }) => `${signature} was not read: ${reason}`),
    ...(reading.state_omitted > 0
      ? [`${reading.state_omitted} more state getters were not read (at most ${MAX_STATE} are)`]
      : []),
    ...input.facts,
    ...proxyUnknowns(input),
    ...held.unknowns,
    ...(input.accessControl ? [ACCESS_CONTROL_UNKNOWN] : []),
    ...(hasRoleHolder ? [] : input.highAreas.map((area) => `who may call the functions behind ${area}`)),
  ]
}
