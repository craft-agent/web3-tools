import { z } from "zod"
import { formatAmount } from "../amount"
import { ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { failureReason, isFailedRead } from "./read.failure"
import { tryReadAccounts } from "./read.risk.controllers"
import { classifyAccount, UNREAD } from "./read.risk.kind"
import { MAX_HOLDERS, type AccountKind, type Holder, type RiskResult } from "./read.risk.schema"
import { digits } from "./read.risk.states"
import type { SolanaAccount } from "./reads"
import { parseTokenAccount } from "./reads.token"
import { withContext, type SlotRead } from "./slot"

/** The largest token accounts of a mint, their owners and their share of the supply, and what could not be told. */
export type HoldersReading = { holders: RiskResult["holders"]; unknowns: string[] }

/** What the shares are shares of: the mint's supply and decimals, and the slot the supply was read at. */
export type Supply = { raw: bigint; decimals: number; readAt: string }

/** How many of the largest accounts the top figure adds up. */
const TOP_ACCOUNTS = 10

const SHARE_SCALE = 10_000n

const SHARE_DIVISOR = 100

const largestSchema = z.array(z.object({ address: z.string(), amount: digits }))

/** `part` as a percent of `supply`, rounded down to two decimals; 0 when the supply is 0. */
function percentOf(part: bigint, supply: bigint): number {
  return supply === 0n ? 0 : Number((part * SHARE_SCALE) / supply) / SHARE_DIVISOR
}

/** The wallet that owns the token account at `address`; `undefined` for an account that is missing or no token account. */
function walletOf(
  client: JsonRpcClient,
  address: string,
  account: SolanaAccount | null | undefined,
): string | undefined {
  if (!account) return undefined
  try {
    return parseTokenAccount(client, "getMultipleAccounts", address, account).facts.owner
  } catch (error) {
    if (error instanceof ToolError) return undefined
    throw error
  }
}

/** The owner of each token account, by the account's address; an account that cannot be read is left out and counted in `unknowns`. */
async function ownersOf(
  client: JsonRpcClient,
  read: SlotRead,
  addresses: readonly string[],
  unknowns: string[],
): Promise<Map<string, string>> {
  const owners = new Map<string, string>()
  const found = await tryReadAccounts(client, read, addresses)
  if ("failure" in found) {
    unknowns.push(`who owns the largest token accounts: the accounts were not read (${found.failure})`)
    return owners
  }
  addresses.forEach((address, index) => {
    const owner = walletOf(client, address, found.accounts[index])
    if (owner !== undefined) owners.set(address, owner)
  })
  const unreadable = addresses.length - owners.size
  if (unreadable > 0) unknowns.push(`who owns ${unreadable} of the largest token accounts: they could not be read`)
  return owners
}

/** What each owner is, by the owner's address; an owner whose account could not be read is `unread`. */
async function kindsOf(
  client: JsonRpcClient,
  read: SlotRead,
  owners: readonly string[],
  unknowns: string[],
): Promise<Map<string, AccountKind>> {
  const kinds = new Map<string, AccountKind>()
  const found = await tryReadAccounts(client, read, owners)
  if ("failure" in found) {
    unknowns.push(`what the owners of the largest token accounts are: their accounts were not read (${found.failure})`)
    return kinds
  }
  owners.forEach((owner, index) => kinds.set(owner, classifyAccount(owner, found.accounts[index] ?? null)))
  return kinds
}

/**
 * The largest token accounts of `mint` (`getTokenLargestAccounts`, at most 20, more counted) read at the read's slot,
 * with their owners (the token accounts are read, then the owners' accounts, to tell a key from a program derived
 * address, a multisig or a program) and their shares of `supply`: `top1_pct` and `top10_pct` add up the largest one and
 * the ten largest. Public endpoints may refuse the method, or fail on a mint with many accounts: that leaves `holders`
 * null with the reason in `unknowns`, never an empty list. A holder whose owner could not be read has `unread` for its
 * owner's kind, and an unknown says so.
 */
export async function readHolders(
  client: JsonRpcClient,
  read: SlotRead,
  mint: string,
  supply: Supply,
): Promise<HoldersReading> {
  const unknowns: string[] = []
  let listed: z.output<typeof largestSchema>
  try {
    listed = await withContext(client, "getTokenLargestAccounts", [mint], largestSchema, read, {
      noun: "a list of the largest token accounts",
    })
  } catch (error) {
    if (!isFailedRead(error)) throw error
    return {
      holders: null,
      unknowns: [
        `how concentrated the holders are: the largest token accounts were not read (${failureReason(error)})`,
      ],
    }
  }
  const sorted = listed
    .map(({ address, amount }) => ({ address, raw: BigInt(amount) }))
    .sort((a, b) => (a.raw === b.raw ? 0 : a.raw < b.raw ? 1 : -1))
  const top = sorted.slice(0, MAX_HOLDERS)
  const addresses = top.map(({ address }) => address)
  const owners = await ownersOf(client, read, addresses, unknowns)
  const kinds = await kindsOf(client, read, [...new Set(owners.values())], unknowns)
  const accounts = top.map(({ address, raw }): Holder => {
    const owner = owners.get(address) ?? null
    const kind = (owner === null ? undefined : kinds.get(owner)) ?? UNREAD
    return {
      account: address,
      owner,
      owner_kind: kind.kind,
      owner_program: kind.owner_program ?? null,
      amount: { raw: raw.toString(), formatted: formatAmount(raw, supply.decimals) },
      share_pct: percentOf(raw, supply.raw),
    }
  })
  const topTen = top.slice(0, TOP_ACCOUNTS).reduce((sum, { raw }) => sum + raw, 0n)
  return {
    holders: {
      accounts,
      accounts_omitted: sorted.length - top.length,
      top1_pct: percentOf(top[0]?.raw ?? 0n, supply.raw),
      top10_pct: percentOf(topTen, supply.raw),
      supply_read_at: supply.readAt,
    },
    unknowns,
  }
}
