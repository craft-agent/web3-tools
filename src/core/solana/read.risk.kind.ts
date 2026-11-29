import { z } from "zod"
import { SOLANA_PROGRAMS, TOKEN_PROGRAMS } from "../chains/solana"
import { isOnCurve, solanaAddressBytes } from "./address"
import { PROGRAM_NAMES } from "./decode.known"
import { MAX_SIGNERS, type AccountKind, type Controller } from "./read.risk.schema"
import type { SolanaAccount } from "./reads"

/** The kind of a token program's account that holds a multisig. */
const MULTISIG_TYPE = "multisig"

const multisigSchema = z.object({
  isInitialized: z.boolean(),
  numRequiredSigners: z.number().int().min(1),
  signers: z.array(z.string()),
})

/** An account that could not be told apart. */
export const UNREAD: AccountKind = { kind: "unread" }

function programOf(address: string): NonNullable<Controller["owner_program"]> {
  return { address, name: PROGRAM_NAMES[address] ?? null }
}

function multisigOf(account: SolanaAccount): AccountKind {
  const info = multisigSchema.safeParse(account.parsed?.info)
  if (!info.success) return UNREAD
  const { isInitialized, numRequiredSigners, signers } = info.data
  if (!isInitialized) return { kind: "account", owner_program: programOf(account.owner) }
  return {
    kind: "multisig",
    threshold: numRequiredSigners,
    signers: signers.slice(0, MAX_SIGNERS),
    signers_omitted: Math.max(signers.length - MAX_SIGNERS, 0),
  }
}

/** Whether `address` is on the ed25519 curve, so that a key can sign for it; `undefined` for text that is no address. */
function onCurve(address: string): boolean | undefined {
  try {
    return isOnCurve(solanaAddressBytes(address, "address"))
  } catch {
    return undefined
  }
}

/**
 * What the address `address` is, from its account as read (`null` when there is none; `jsonParsed`, so that an SPL
 * multisig shows its threshold): an executable account is a `program`; a token program's multisig a `multisig` with its
 * threshold and signers (at most 11); the rest by the curve and the owner. On the curve, with no account or one the
 * System program owns, it is a `key`, and one another program owns is an `account`; off the curve it is a `pda`, with
 * its owner program where the account exists. Text that is no address, and a multisig that cannot be read, are `unread`.
 */
export function classifyAccount(address: string, account: SolanaAccount | null): AccountKind {
  const isKey = onCurve(address)
  if (isKey === undefined) return UNREAD
  if (account === null) return isKey ? { kind: "key" } : { kind: "pda" }
  const ownedBy = programOf(account.owner)
  if (account.executable) return { kind: "program", owner_program: ownedBy }
  if (TOKEN_PROGRAMS.includes(account.owner) && account.parsed?.type === MULTISIG_TYPE) return multisigOf(account)
  if (!isKey) return { kind: "pda", owner_program: ownedBy }
  return account.owner === SOLANA_PROGRAMS.systemProgram ? { kind: "key" } : { kind: "account", owner_program: ownedBy }
}
