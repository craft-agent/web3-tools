import type { SourceName, UnverifiedLookup, VerifiedLookup } from "./abi.sources.types"

const SOURCE_LABELS: Readonly<Record<SourceName, string>> = { sourcify: "Sourcify", etherscan: "Etherscan" }

function listed(words: readonly string[]): string {
  return words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
}

/**
 * What follows "not verified" (or "no verified ABI") for a lookup no source verified: nothing when every source was
 * asked, else where it looked and which source was not asked, with why (` on Sourcify, and Etherscan was not asked
 * (no ETHERSCAN_API_KEY)`). A source that was not asked said nothing of the contract, so the bare words would read
 * as an answer it never gave.
 */
export function unaskedWords({ checked, unchecked }: UnverifiedLookup): string {
  if (unchecked.length === 0) return ""
  const where = checked.length === 0 ? "" : ` on ${listed(checked.map((source) => SOURCE_LABELS[source]))}`
  const unasked = unchecked.map(({ source, reason }) => `${SOURCE_LABELS[source]} was not asked (${reason})`)
  return `${where}, and ${listed(unasked)}`
}

/** The first of `lookups` that no source verified while a source was not asked; `undefined` when there is none. */
export function firstUnasked(lookups: readonly (VerifiedLookup | null)[]): UnverifiedLookup | undefined {
  return lookups.find(
    (lookup): lookup is UnverifiedLookup => lookup?.status === "unverified" && lookup.unchecked.length > 0,
  )
}
