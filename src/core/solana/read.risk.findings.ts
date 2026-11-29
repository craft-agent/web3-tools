import type { MintView } from "./read.mint"
import { power, ROLES, type Power, type RoleHolder } from "./read.risk.power"
import { SEVERITIES, type Controller, type Finding, type RiskResult } from "./read.risk.schema"

/** Where a mint's concentration starts to read as a few accounts holding most: the share of one account, or of ten. */
const TOP1_MEDIUM_PCT = 50
const TOP10_MEDIUM_PCT = 80

/** What the mint's own two authorities say: new tokens can be minted or the supply is fixed, and whether accounts can be frozen. */
export function authorityPowers(view: MintView): { powers: Power[]; holders: RoleHolder[] } {
  const { mintAuthority } = view
  const { freezeAuthority } = view.facts
  const powers = [
    mintAuthority === null
      ? power("info", "mint", "the supply is fixed", { mint_authority: null })
      : power("high", "mint", "new tokens can be minted", { mint_authority: mintAuthority }, [ROLES.mintAuthority]),
    ...(freezeAuthority === null
      ? []
      : [
          power("high", "blocklist", "any holder's account can be frozen", { freeze_authority: freezeAuthority }, [
            ROLES.freezeAuthority,
          ]),
        ]),
  ]
  const holders = [
    { role: ROLES.mintAuthority, address: mintAuthority },
    { role: ROLES.freezeAuthority, address: freezeAuthority },
  ]
  return { powers, holders }
}

/**
 * What the Token Metadata account says of who can change the mint's name, symbol and image: a mutable one (low) and its
 * update authority as a role, an immutable one (info). An account that could not be read, or is not there, says nothing:
 * the caller names the first as an unknown.
 */
export function metaplexPowers(view: MintView): { powers: Power[]; holders: RoleHolder[] } {
  const { metadata } = view.metaplex
  if (metadata === null) return { powers: [], holders: [] }
  if (!metadata.isMutable) {
    const evidence = { source: "metaplex", is_mutable: false }
    return {
      powers: [power("info", "metadata", "its name, symbol and image cannot be changed", evidence)],
      holders: [],
    }
  }
  const evidence = { source: "metaplex", update_authority: metadata.updateAuthority, is_mutable: true }
  const roles = [ROLES.metadataUpdateAuthority]
  return {
    powers: [power("low", "metadata", "its name, symbol and image can be changed", evidence, roles)],
    holders: [{ role: ROLES.metadataUpdateAuthority, address: metadata.updateAuthority }],
  }
}

/** The concentration of the largest accounts: a few accounts holding most (medium), else info; confidence medium, as a pool or an exchange holds for many. */
export function holdersPower(holders: NonNullable<RiskResult["holders"]>): Power | undefined {
  if (holders.accounts.length === 0) return undefined
  const evidence = { top1_pct: holders.top1_pct, top10_pct: holders.top10_pct, accounts: holders.accounts.length }
  const concentrated = holders.top1_pct >= TOP1_MEDIUM_PCT || holders.top10_pct >= TOP10_MEDIUM_PCT
  return concentrated
    ? power("medium", "holders", "a few accounts hold most of the supply", evidence, [], "medium")
    : power("info", "holders", "the largest accounts do not hold most of the supply", evidence, [], "medium")
}

function actsAlone({ kind, threshold }: Controller): boolean {
  return kind === "key" || (kind === "multisig" && threshold === 1)
}

/**
 * A role that a single key (an on-curve address, or a multisig that needs one signature) holds while a high finding
 * rests on it: one finding per such address, with its roles and the areas of the findings.
 */
export function singleKeyFindings(controllers: readonly Controller[], powers: readonly Power[]): Finding[] {
  const high = powers.filter(({ finding }) => finding.severity === "high")
  const alone = controllers.filter(
    (controller) => actsAlone(controller) && high.some(({ roles }) => roles.includes(controller.role)),
  )
  return [...new Set(alone.map(({ address }) => address))].map((address): Finding => {
    const held = alone.filter((controller) => controller.address === address)
    const { kind, threshold } = held[0] as Controller
    const roles = held.map(({ role }) => role)
    const areas = [
      ...new Set(
        high.filter((entry) => entry.roles.some((role) => roles.includes(role))).map(({ finding }) => finding.area),
      ),
    ]
    return {
      severity: "medium",
      area: "control",
      finding: "a single key holds powers above",
      evidence: { address, kind, ...(threshold === undefined ? {} : { threshold }), roles, areas },
      confidence: "high",
    }
  })
}

/** The findings, the most serious first, then by area; findings alike keep their order. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      (a.area < b.area ? -1 : a.area > b.area ? 1 : 0),
  )
}
