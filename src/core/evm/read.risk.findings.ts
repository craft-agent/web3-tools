import type { UnverifiedLookup } from "./abi.sources.types"
import { unaskedWords } from "./abi.sources.words"
import type { Power, PowerClass } from "./contract.powers"
import type { ProxyInfo } from "./proxy"
import { BEACON_OWNER_ROLE, PROXY_ADMIN_ROLE, PROXY_ROLES } from "./read.risk.controllers"
import type { RiskFacts } from "./read.risk.facts"
import { SEVERITIES, type Controller, type Finding } from "./read.risk.schema"
import { entryOf, renouncedOwners, valuesOfClass, type StateEntry } from "./read.risk.state"

type Severity = Finding["severity"]

/** What whoever may call the functions a class names could do, and how much it matters to a holder. */
const POWER_EFFECTS: Readonly<Record<PowerClass, { severity: Severity; what: string }>> = {
  mint: { severity: "high", what: "create more of the token, diluting every holder" },
  pause: { severity: "high", what: "stop transfers for everyone" },
  blocklist: { severity: "high", what: "freeze or block chosen holders" },
  trading: { severity: "high", what: "switch trading on or off" },
  upgrade: { severity: "high", what: "replace the contract's code, and with it every rule" },
  fees: { severity: "medium", what: "set or change fees or taxes on transfers" },
  limits: { severity: "medium", what: "cap how much one wallet may hold, buy or move" },
  funds: { severity: "medium", what: "move out the tokens or coins the contract holds" },
  burn: { severity: "medium", what: "destroy tokens" },
  control: { severity: "info", what: "hand control to someone else, grant roles or give them up" },
}

/** Whether the proxy's code can be replaced by someone: every pattern but a minimal proxy. */
export function isUpgradeable(proxy: ProxyInfo | null): boolean {
  return proxy !== null && proxy.type !== "eip1167"
}

function controllerOf(controllers: readonly Controller[], role: string): Controller | undefined {
  return controllers.find((controller) => controller.role === role)
}

/**
 * The finding that unverified code is: what it can do is guessed from its selectors. `unasked` is the lookup of the
 * code when a source was not asked about it: the finding then names where it looked and which source was not asked,
 * and its confidence is medium, since that source may hold the code.
 */
export function codeFinding(unasked?: UnverifiedLookup): Finding {
  const where = unasked === undefined ? "" : unaskedWords(unasked)
  return {
    severity: "high",
    area: "code",
    finding: `the code that runs is not verified${where}: what it can do is guessed from its selectors`,
    evidence:
      unasked === undefined
        ? { verified: false }
        : { verified: false, checked: unasked.checked, unchecked: unasked.unchecked },
    confidence: unasked === undefined ? "high" : "medium",
  }
}

/** What the proxy pattern says of whether the code can be replaced, and who may. */
export function proxyFindings(proxy: ProxyInfo | null, controllers: readonly Controller[]): Finding[] {
  if (proxy === null) return []
  const base = { type: proxy.type, implementation: proxy.implementation }
  if (proxy.type === "eip1167") {
    return [
      {
        severity: "info",
        area: "upgrade",
        finding: "the contract is fixed to its implementation: its code cannot be replaced",
        evidence: base,
        confidence: "high",
      },
    ]
  }
  const admin = proxy.admin ?? null
  const adminController = controllerOf(controllers, PROXY_ADMIN_ROLE)
  const evidence: Finding["evidence"] = { ...base, admin, admin_kind: adminController?.kind ?? null }
  if (proxy.type === "eip1967_beacon") {
    const owner = controllerOf(controllers, BEACON_OWNER_ROLE)
    return [
      {
        severity: "high",
        area: "upgrade",
        finding: "the code can be replaced by whoever controls the beacon it forwards through",
        evidence: {
          ...evidence,
          beacon: proxy.beacon ?? null,
          beacon_owner: owner?.address ?? null,
          beacon_owner_kind: owner?.kind ?? null,
        },
        confidence: "high",
      },
    ]
  }
  return [
    {
      severity: "high",
      area: "upgrade",
      finding: "the code can be replaced",
      evidence,
      confidence: admin === null ? "medium" : "high",
    },
  ]
}

/**
 * One finding per class of power the names suggest, with the severity of its class; the confidence is medium from a
 * verified ABI and low from guessed names. The upgrade class is left to the proxy finding when the proxy has one.
 * Fees and limits carry the current values of the state getters named like them.
 */
export function powerFindings(
  powers: readonly Power[],
  proxy: ProxyInfo | null,
  state: readonly StateEntry[],
): Finding[] {
  return powers
    .filter(({ class: powerClass }) => !(powerClass === "upgrade" && isUpgradeable(proxy)))
    .map((power): Finding => {
      const { severity, what } = POWER_EFFECTS[power.class]
      const values = valuesOfClass(state, power.class)
      return {
        severity,
        area: power.class,
        finding: `functions named for this exist, and whoever may call them can ${what}`,
        evidence: {
          functions: power.functions,
          ...(power.functions_omitted > 0 ? { functions_omitted: power.functions_omitted } : {}),
          ...(Object.keys(values).length > 0 ? { current_values: values } : {}),
        },
        confidence: power.basis === "verified_abi" ? "medium" : "low",
      }
    })
}

/** Ownership given up: the owner getters answer the zero address; a proxy that can still be upgraded is said to be. */
export function renouncedFindings(
  state: readonly StateEntry[],
  proxy: ProxyInfo | null,
  controllers: readonly Controller[],
): Finding[] {
  const roles = renouncedOwners(state)
  if (roles.length === 0) return []
  const admin = isUpgradeable(proxy)
    ? controllers.find(({ role, kind }) => PROXY_ROLES.includes(role) && kind !== "nobody")
    : undefined
  return [
    {
      severity: "info",
      area: "control",
      finding: "ownership is renounced: functions only the owner may call can no longer run",
      evidence: {
        roles,
        ...(admin === undefined
          ? {}
          : { admin_can_still_change_code: true, admin: admin.address, admin_kind: admin.kind }),
      },
      confidence: "high",
    },
  ]
}

function actsAlone({ kind, threshold }: Controller): boolean {
  return kind === "key" || kind === "delegated_account" || (kind === "multisig" && threshold === 1)
}

/**
 * A role held by a single key (an address with no code, or a delegated one) or a multisig that needs one signature,
 * while `findings` hold a high power: one finding per such address, with its roles. Which role holds which power is
 * not read, so the confidence is at most medium, and low when every high power was only guessed.
 */
export function singleKeyFindings(controllers: readonly Controller[], findings: readonly Finding[]): Finding[] {
  const high = findings.filter(({ severity, area }) => severity === "high" && area !== "code")
  if (high.length === 0) return []
  const areas = [...new Set(high.map(({ area }) => area))]
  const confidence = high.some((finding) => finding.confidence !== "low") ? "medium" : "low"
  const alone = controllers.filter(actsAlone)
  return [...new Set(alone.map(({ address }) => address))].map((address): Finding => {
    const held = alone.filter((controller) => controller.address === address)
    const { kind, threshold } = held[0] as Controller
    return {
      severity: "medium",
      area: "control",
      finding: "a single key controls powers above",
      evidence: {
        address,
        kind,
        ...(threshold === undefined ? {} : { threshold }),
        roles: held.map(({ role }) => role),
        areas,
      },
      confidence,
    }
  })
}

/** `paused()` answered true: transfers are stopped now. */
export function pausedFindings(state: readonly StateEntry[]): Finding[] {
  const entry = entryOf(state, "paused")
  if (entry?.type !== "bool" || entry.value !== true) return []
  return [
    {
      severity: "high",
      area: "pause",
      finding: "transfers are paused now",
      evidence: { paused: true },
      confidence: "high",
    },
  ]
}

/** Neither `totalSupply` nor `decimals` answered: not a token, or not one this read can see. Nothing when a read failed. */
export function notATokenFindings(facts: RiskFacts, complete: boolean): Finding[] {
  if (!complete || facts.decimals !== null || facts.total_supply !== null) return []
  return [
    {
      severity: "info",
      area: "code",
      finding: "it may not be a token",
      evidence: { unanswered: ["decimals()", "totalSupply()"] },
      confidence: "medium",
    },
  ]
}

/** The findings, the most serious first, then by area; findings alike keep their order. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      (a.area < b.area ? -1 : a.area > b.area ? 1 : 0),
  )
}
