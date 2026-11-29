import { anchorLegacyContent, programMetadataContent, type IdlAddresses, type IdlContent } from "./idl.account"
import { parseIdlText } from "./idl.parse"
import { IdlUnreadable, type IdlLookup, type LoadedIdl } from "./idl.types"
import type { SolanaAccount } from "./reads"

/** One place's answer: no account, an IDL, or an account that holds none this read can open. */
type Attempt = { status: "absent" } | { status: "read"; loaded: LoadedIdl } | { status: "unreadable"; reason: string }

function attempt(
  label: string,
  source: LoadedIdl["source"],
  address: string,
  account: SolanaAccount | null,
  content: (account: SolanaAccount) => IdlContent,
): Attempt {
  if (account === null) return { status: "absent" }
  try {
    const { text, authority } = content(account)
    return { status: "read", loaded: { source, address, authority, idl: parseIdlText(text) } }
  } catch (error) {
    if (error instanceof IdlUnreadable) return { status: "unreadable", reason: `${label} ${address}: ${error.message}` }
    throw error
  }
}

/**
 * What the two accounts that may hold `program`'s IDL, read together (`null` for one that does not exist), say. Program
 * Metadata comes first: when its account exists but cannot be opened the IDL is `not_read`, with the reason, and the
 * legacy account is not used in its place, since the current IDL is the one that could not be read. `none` only when
 * neither account exists.
 */
export function lookupIdl(
  program: string,
  addresses: IdlAddresses,
  [metadata, legacy]: readonly [SolanaAccount | null, SolanaAccount | null],
): IdlLookup {
  const current = attempt(
    "The Program Metadata account",
    "program_metadata",
    addresses.programMetadata,
    metadata,
    (account) => programMetadataContent(program, account),
  )
  if (current.status === "read") return { status: "read", loaded: current.loaded }
  if (current.status === "unreadable") return { status: "not_read", reason: current.reason }
  const old = attempt("The Anchor IDL account", "anchor_legacy", addresses.anchorLegacy, legacy, (account) =>
    anchorLegacyContent(program, account),
  )
  if (old.status === "read") return { status: "read", loaded: old.loaded }
  if (old.status === "unreadable") return { status: "not_read", reason: old.reason }
  return { status: "none" }
}
