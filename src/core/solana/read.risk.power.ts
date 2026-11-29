import type { Finding } from "./read.risk.schema"

/** The roles a `risk` result names, as `controllers` and a finding's `roles` show them. */
export const ROLES = {
  mintAuthority: "mint_authority",
  freezeAuthority: "freeze_authority",
  transferFeeAuthority: "transfer_fee_authority",
  withdrawWithheldAuthority: "withdraw_withheld_authority",
  permanentDelegate: "permanent_delegate",
  transferHookAuthority: "transfer_hook_authority",
  pauseAuthority: "pause_authority",
  closeAuthority: "close_authority",
  rateAuthority: "rate_authority",
  scaledUiAmountAuthority: "scaled_ui_amount_authority",
  metadataPointerAuthority: "metadata_pointer_authority",
  tokenMetadataUpdateAuthority: "token_metadata_update_authority",
  metadataUpdateAuthority: "metadata_update_authority",
} as const

/** Who holds a role, as the mint's state names it; `null` when nobody does. */
export type RoleHolder = { role: string; address: string | null }

/** A finding with the roles whose holders can bring it about, for the rule on a single key. */
export type Power = { finding: Finding; roles: readonly string[] }

/** A finding with the roles behind it; its confidence is high, as it is read from the chain's state, unless said. */
export function power(
  severity: Finding["severity"],
  area: Finding["area"],
  finding: string,
  evidence: Finding["evidence"],
  roles: readonly string[] = [],
  confidence: Finding["confidence"] = "high",
): Power {
  return { finding: { severity, area, finding, evidence, confidence }, roles }
}
