import { SOLANA_PROGRAMS, solanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { solanaClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { isOnCurve, parseSolanaAddress, solanaAddressBytes } from "./address"
import { PROGRAM_NAMES } from "./decode.known"
import { addressFacts, FACT_KINDS, type AddressFacts, type FactKind } from "./read.address.facts"
import type { AddressResult } from "./read.address.schema"
import { failureReason, isFailedRead } from "./read.failure"
import { solText } from "./read.format"
import { classifyRecipient, rentExemptMinimum, type SolanaAccount } from "./reads"
import { readAccounts, SlotRead, slotSummary } from "./slot"

/** What `address` takes: the cluster's key and the address, both optional until the method needs them. */
export type AddressArgs = { chain?: string; address?: string }

type Kind = AddressResult["kind"]

const NO_ACCOUNT_NOTE = "No account is at this address: never funded or closed."

const RENT_SLOT_NOTE =
  "The rent-exempt minimum comes from getMinimumBalanceForRentExemption, which reports no slot, so it may be from a slot after the one read."

/** Programs that own accounts of a kind of their own, by owner. */
const OWNER_KINDS: Readonly<Record<string, Kind>> = {
  [SOLANA_PROGRAMS.stakeProgram]: "stake",
  [SOLANA_PROGRAMS.voteProgram]: "vote",
  [SOLANA_PROGRAMS.addressLookupTableProgram]: "lookup_table",
  [SOLANA_PROGRAMS.programMetadataProgram]: "program_metadata",
}

function isFactKind(kind: Kind): kind is FactKind {
  return (FACT_KINDS as readonly Kind[]).includes(kind)
}

/** What kind of address `account` (as read; `null` for none) is. */
function kindOf(account: SolanaAccount | null): Kind {
  const recipient = classifyRecipient(account)
  if (account === null || recipient === "new") return "none"
  return recipient === "other" ? (OWNER_KINDS[account.owner] ?? "data") : recipient
}

/** The rent-exempt minimum for `space` bytes, or why it could not be read. */
async function rentMinimumOf(client: JsonRpcClient, space: number): Promise<{ lamports: bigint } | { reason: string }> {
  try {
    return { lamports: await rentExemptMinimum(client, space) }
  } catch (error) {
    if (!isFailedRead(error)) throw error
    return { reason: failureReason(error) }
  }
}

/**
 * What the address is on `chain`, at one slot: whether an account is there, what kind (a wallet, a program, a token
 * account, a mint, a nonce, a stake, a vote or lookup table account, Program Metadata's or other data), its balance,
 * owner and size, whether the address is on the curve (a key can sign for it) or a program derived address, whether
 * its balance covers the rent-exempt minimum and, for token accounts, mints, nonces, stakes and lookup tables, facts
 * from the data the node parsed. The account is read with one `getMultipleAccounts` (`jsonParsed`); the minimum comes
 * from `getMinimumBalanceForRentExemption`, which gives no slot, and the result says so.
 */
export async function readAddress(args: AddressArgs, ctx: ToolContext, deps: RpcDeps): Promise<AddressResult> {
  if (args.chain === undefined || args.address === undefined) {
    throw new ToolError("invalid_argument", 'Method "address" needs `chain` and `address`.')
  }
  const chain = solanaChain(args.chain)
  const address = parseSolanaAddress(args.address, "address")
  const client = solanaClient(chain, { ...deps, signal: ctx.signal })
  const read = new SlotRead({ signal: ctx.signal })
  const [account] = await readAccounts(client, read, [address], { encoding: "jsonParsed" })
  const kind = kindOf(account)
  const base = {
    chain: chain.key,
    address,
    slot: slotSummary(read),
    on_curve: isOnCurve(solanaAddressBytes(address, "address")),
  }
  if (account === null) {
    return {
      ...base,
      exists: false,
      kind,
      note: NO_ACCOUNT_NOTE,
      balance: solText(chain, 0n),
      owner: null,
      executable: false,
      space: null,
      rent_exempt: null,
      rent_minimum: null,
      facts: null,
      not_read: [],
    }
  }
  const rent = await rentMinimumOf(client, account.space)
  const { facts, notRead }: AddressFacts = isFactKind(kind)
    ? addressFacts(chain, kind, account)
    : { facts: null, notRead: [] }
  return {
    ...base,
    exists: true,
    kind,
    note: null,
    balance: solText(chain, account.lamports),
    owner: { address: account.owner, name: PROGRAM_NAMES[account.owner] ?? null },
    executable: account.executable,
    space: account.space,
    rent_exempt: "lamports" in rent ? account.lamports >= rent.lamports : null,
    rent_minimum: "lamports" in rent ? solText(chain, rent.lamports) : null,
    facts,
    not_read: [
      ...notRead,
      "lamports" in rent ? RENT_SLOT_NOTE : `The rent-exempt minimum was not read: ${rent.reason}`,
    ],
  }
}
