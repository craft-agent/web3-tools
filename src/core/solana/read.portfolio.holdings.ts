import { TOKEN_PROGRAMS } from "../chains/solana"
import { ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { NO_LABEL, type TokenLabel } from "./metadata"
import type { MintView } from "./read.mint"
import { tokenAccountsByOwner, type SlotRead } from "./slot"

/** The most mints of an owner's holdings whose accounts (and Token Metadata accounts) a portfolio reads; the rest are listed raw. */
export const MAX_MINTS_READ = 200

/** What an owner holds of one mint, summed over its token accounts. */
export type Held = { mint: string; raw: bigint; decimals: number; accounts: number }

/** A fungible holding with its label; `NO_LABEL` where its mint was not read. */
export type Fungible = Held & { label: TokenLabel }

/** A holding of a mint with 0 decimals and a supply of 1, which is an NFT. */
export type NftHeld = Held & { view: MintView }

/**
 * What `owner` holds under the Token and Token-2022 programs at the read's slot, grouped by mint (amounts summed over
 * the token accounts, accounts counted) in the order the node lists them. A mint the owner holds none of, in any
 * account, is dropped and counted in `zeroBalances`.
 */
export async function readHeld(
  client: JsonRpcClient,
  read: SlotRead,
  owner: string,
): Promise<{ held: Held[]; zeroBalances: number }> {
  const byMint = new Map<string, Held>()
  for (const program of TOKEN_PROGRAMS) {
    for (const account of await tokenAccountsByOwner(client, read, owner, program)) {
      const known = byMint.get(account.mint)
      if (known === undefined) {
        byMint.set(account.mint, { mint: account.mint, raw: account.amount, decimals: account.decimals, accounts: 1 })
      } else {
        known.raw += account.amount
        known.accounts += 1
      }
    }
  }
  const all = [...byMint.values()]
  return { held: all.filter(({ raw }) => raw > 0n), zeroBalances: all.filter(({ raw }) => raw === 0n).length }
}

/**
 * Splits the holdings into fungible tokens and NFTs from the mints read for the first of them (`views`, in the order
 * of `held`): a mint with 0 decimals and a supply of 1 is an NFT. A holding whose mint was not read (beyond the cap,
 * or one that could not be read) is listed as a fungible holding without a label, and `notRead` says how many.
 */
export function classify(
  held: readonly Held[],
  views: readonly (MintView | ToolError)[],
): { fungible: Fungible[]; nfts: NftHeld[]; notRead: string[] } {
  const fungible: Fungible[] = []
  const nfts: NftHeld[] = []
  let beyond = 0
  const failed: ToolError[] = []
  for (const [index, holding] of held.entries()) {
    const view = views[index]
    if (view === undefined || view instanceof ToolError) {
      if (view === undefined) beyond += 1
      else failed.push(view)
      fungible.push({ ...holding, label: NO_LABEL })
    } else if (view.facts.decimals === 0 && view.facts.supply === 1n) {
      nfts.push({ ...holding, view })
    } else {
      fungible.push({ ...holding, label: view.label })
    }
  }
  const [firstFailure] = failed
  return {
    fungible,
    nfts,
    notRead: [
      ...(beyond === 0
        ? []
        : [
            `${beyond} holdings of mints beyond the first ${MAX_MINTS_READ} were not read: they are listed without a name or symbol, and an NFT among them is listed as a token.`,
          ]),
      ...(firstFailure === undefined
        ? []
        : [
            `${failed.length} mints could not be read (${firstFailure.message}): their holdings are listed without a name or symbol.`,
          ]),
    ],
  }
}
