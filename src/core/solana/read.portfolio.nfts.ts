import { z } from "zod"
import { HELIUS_KEY_VARIABLE } from "../rpc/providers"
import type { JsonRpcClient } from "../rpc/client"
import { failureReason, isFailedRead } from "./read.failure"
import type { NftHeld } from "./read.portfolio.holdings"
import type { PortfolioResult } from "./read.portfolio.schema"
import { cutChars } from "./read.text"
import { unreadable, wholeNumber } from "./reads"

/** Helius returns up to 1000 assets a page; a portfolio reads at most this many pages. */
const DAS_PAGE_SIZE = 1000
const DAS_MAX_PAGES = 3

const METHOD = "getAssetsByOwner"

/**
 * One NFT of a portfolio: `id` is the mint of a token account's NFT, or the asset id Helius gives (a compressed NFT's is
 * no mint); `interface` is Helius's (`V1_NFT`, `ProgrammableNFT`, `MplCoreAsset`, ...), `null` for an NFT found in a
 * token account; `collection` is the verified one, when there is one.
 */
export type Nft = PortfolioResult["nfts"][number]

/** Where the NFTs of a portfolio come from, with the slot of Helius's index when they come from it. */
export type NftSource = PortfolioResult["nfts_source"]

/** The NFTs of an owner. */
export type NftList = { nfts: Nft[]; more: boolean; source: NftSource; notRead: string[] }

const assetSchema = z.object({
  id: z.string(),
  interface: z.string().nullish(),
  content: z.object({ metadata: z.object({ name: z.string().nullish() }).nullish() }).nullish(),
  grouping: z.array(z.object({ group_key: z.string(), group_value: z.string() })).nullish(),
  compression: z.object({ compressed: z.boolean().nullish() }).nullish(),
})

const pageSchema = z.object({ last_indexed_slot: wholeNumber.nullish(), items: z.array(assetSchema) })

const COLLECTION_GROUP = "collection"

const NOT_IN_TOKEN_ACCOUNTS = `Compressed NFTs and Core assets are not held in token accounts, so they were not read; ${HELIUS_KEY_VARIABLE} lists them through Helius.`

function nftOf(asset: z.output<typeof assetSchema>): Nft {
  const name = asset.content?.metadata?.name
  return {
    id: asset.id,
    interface: asset.interface ?? null,
    name: name === undefined || name === null ? null : cutChars(name, "name", []),
    collection: asset.grouping?.find((group) => group.group_key === COLLECTION_GROUP)?.group_value ?? null,
    compressed: asset.compression?.compressed === true,
  }
}

/**
 * The assets `owner` holds that Helius's DAS API lists (`getAssetsByOwner` with `ownerAddress`, a 1-based `page`, a
 * `limit` of 1000 and `options` leaving out fungible tokens and zero balances; the reply's `result` holds `items` and
 * `last_indexed_slot`: https://www.helius.dev/docs/api-reference/das/getassetsbyowner), compressed NFTs and Core assets
 * included. Pages are read until one is not full or the third; `more` says the third was full. `lastIndexedSlot` is
 * the lowest of the pages' `last_indexed_slot`, a slot of Helius's index, not of the read.
 */
async function assetsByOwner(
  client: JsonRpcClient,
  owner: string,
): Promise<{ nfts: Nft[]; more: boolean; lastIndexedSlot: number | null }> {
  const nfts: Nft[] = []
  let lastIndexedSlot: number | null = null
  let more = false
  for (let page = 1; page <= DAS_MAX_PAGES; page++) {
    const answer = pageSchema.safeParse(
      await client.call(METHOD, {
        ownerAddress: owner,
        page,
        limit: DAS_PAGE_SIZE,
        options: { showFungible: false, showZeroBalance: false },
      }),
    )
    if (!answer.success) throw unreadable(client, METHOD, "a list of assets")
    const { items, last_indexed_slot: indexed } = answer.data
    nfts.push(...items.map(nftOf))
    if (indexed !== undefined && indexed !== null) lastIndexedSlot = Math.min(lastIndexedSlot ?? indexed, indexed)
    if (items.length < DAS_PAGE_SIZE) break
    more = page === DAS_MAX_PAGES
  }
  return { nfts, more, lastIndexedSlot }
}

/** The NFTs among the holdings, from their Token Metadata or Token-2022 metadata: only what token accounts hold. */
function fromTokenAccounts(held: readonly NftHeld[]): Nft[] {
  return held.map(({ mint, view }) => {
    const verified = view.metaplex.metadata?.collection
    return {
      id: mint,
      interface: null,
      name: view.label.name,
      collection: verified?.verified ? verified.key : null,
      compressed: false,
    }
  })
}

/**
 * The NFTs of `owner`: with a Helius key from DAS, which also lists compressed NFTs and Core assets, else from the
 * token accounts the read already holds (`held`, those of a mint with 0 decimals and a supply of 1), named by their
 * Token Metadata accounts, with a note that the others were not read. A DAS request that failed falls back to the token
 * accounts and says so, never reading as "no NFTs".
 */
export async function readNfts(client: JsonRpcClient, owner: string, held: readonly NftHeld[]): Promise<NftList> {
  const fromAccounts = (notRead: string[]): NftList => ({
    nfts: fromTokenAccounts(held),
    more: false,
    source: { name: "token_accounts", last_indexed_slot: null },
    notRead: [...notRead, NOT_IN_TOKEN_ACCOUNTS],
  })
  if (client.provider !== "helius") return fromAccounts([])
  try {
    const { nfts, more, lastIndexedSlot } = await assetsByOwner(client, owner)
    return {
      nfts,
      more,
      source: { name: "helius_das", last_indexed_slot: lastIndexedSlot === null ? null : String(lastIndexedSlot) },
      notRead: [],
    }
  } catch (error) {
    if (!isFailedRead(error)) throw error
    return fromAccounts([`Helius's asset list was not read (${failureReason(error)}); NFTs come from token accounts.`])
  }
}
