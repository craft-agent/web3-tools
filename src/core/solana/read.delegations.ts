import { formatAmount } from "../amount"
import { solanaChain, TOKEN_PROGRAMS } from "../chains/solana"
import { ToolError } from "../errors"
import { solanaClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { associatedTokenAddress, parseSolanaAddress } from "./address"
import { MAX_DELEGATIONS, type DelegationsResult } from "./read.delegations.schema"
import { NO_LABEL } from "./metadata"
import { readMints, type MintView } from "./read.mint"
import { SlotRead, slotSummary, tokenAccountsByOwner, type OwnedTokenAccount } from "./slot"

/** What `delegations` takes: the cluster's key and the owner, both optional until the method needs them. */
export type DelegationsArgs = { chain?: string; owner?: string }

const PERMANENT_DELEGATE_NOTE =
  "A Token-2022 mint's permanent delegate is set on the mint, not on a token account, so it is not listed here."

type Delegated = { program: string; account: OwnedTokenAccount }

/** Orders by mint, then by account. */
function byMintThenAccount(a: Delegated, b: Delegated): number {
  if (a.account.mint !== b.account.mint) return a.account.mint < b.account.mint ? -1 : 1
  if (a.account.address === b.account.address) return 0
  return a.account.address < b.account.address ? -1 : 1
}

/**
 * The token accounts `owner` holds, under the Token and Token-2022 programs, that name a delegate, read at one slot
 * together with their mints and the Token Metadata accounts of those: the delegate, what it may still move, the
 * balance, the state and whether the account is the owner's associated token account for the mint, the only kind
 * `web3_solana_revoke` revokes. Ordered by mint and then account, at most 100.
 */
export async function readDelegations(
  args: DelegationsArgs,
  ctx: ToolContext,
  deps: RpcDeps,
): Promise<DelegationsResult> {
  if (args.chain === undefined || args.owner === undefined) {
    throw new ToolError("invalid_argument", 'Method "delegations" needs `chain` and `owner`.')
  }
  const chain = solanaChain(args.chain)
  const owner = parseSolanaAddress(args.owner, "owner")
  const client = solanaClient(chain, { ...deps, signal: ctx.signal })
  const read = new SlotRead({ signal: ctx.signal })
  const delegated: Delegated[] = []
  for (const program of TOKEN_PROGRAMS) {
    for (const account of await tokenAccountsByOwner(client, read, owner, program)) {
      if (account.delegate !== null) delegated.push({ program, account })
    }
  }
  delegated.sort(byMintThenAccount)
  const listed = delegated.slice(0, MAX_DELEGATIONS)
  const mints = [...new Set(listed.map(({ account }) => account.mint))]
  const views = new Map<string, MintView | ToolError>(
    (await readMints(client, read, mints)).map((view, index) => [mints[index] as string, view]),
  )
  const unreadMints = [...views.values()].filter((view): view is ToolError => view instanceof ToolError)
  const [firstUnread] = unreadMints
  return {
    chain: chain.key,
    owner,
    slot: slotSummary(read),
    items: listed.map(({ program, account }) => {
      const view = views.get(account.mint)
      return {
        account: account.address,
        mint: account.mint,
        label: view === undefined || view instanceof ToolError ? NO_LABEL : view.label,
        delegate: account.delegate as string,
        delegated: {
          raw: String(account.delegatedAmount),
          formatted: formatAmount(account.delegatedAmount, account.decimals),
        },
        balance: { raw: String(account.amount), formatted: formatAmount(account.amount, account.decimals) },
        state: account.state,
        associated: account.address === associatedTokenAddress(owner, account.mint, program),
      }
    }),
    omitted: delegated.length - listed.length,
    not_read: [
      ...(firstUnread === undefined
        ? []
        : [`${unreadMints.length} mints could not be read (${firstUnread.message}): their accounts have no label.`]),
      PERMANENT_DELEGATE_NOTE,
    ],
  }
}
