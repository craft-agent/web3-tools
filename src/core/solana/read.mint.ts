import { z } from "zod"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { metadataAddress } from "./address"
import {
  parseMetaplexMetadata,
  token2022Metadata,
  tokenLabel,
  type MetadataRead,
  type MetaplexMetadata,
  type Token2022Metadata,
  type TokenLabel,
} from "./metadata"
import { unreadable, type SolanaAccount } from "./reads"
import { mintFactsOf, type MintFacts } from "./reads.token"
import { readAccounts, type SlotRead } from "./slot"

/** The method that answers a mint with its Token Metadata account. */
const METHOD = "getMultipleAccounts"

const authoritySchema = z.object({ mintAuthority: z.string().nullish() })

/** The Token Metadata account of a mint: whether one is at its address, and what it says when it can be read. */
export type MetaplexAccount = MetadataRead<MetaplexMetadata> & { exists: boolean }

/** A token mint with everything one read of it and its Token Metadata account gives. */
export type MintView = {
  mint: string
  facts: MintFacts
  /** `null` when the mint can no longer mint more. */
  mintAuthority: string | null
  metaplex: MetaplexAccount
  token2022: MetadataRead<Token2022Metadata>
  label: TokenLabel
}

function metaplexOf(mint: string, account: SolanaAccount | null): MetaplexAccount {
  if (account === null) return { exists: false, metadata: null, reason: null }
  if (account.owner !== SOLANA_PROGRAMS.tokenMetadataProgram || account.data === undefined) {
    return {
      exists: true,
      metadata: null,
      reason: `the account at the metadata address is owned by ${account.owner}, not Token Metadata`,
    }
  }
  const read = parseMetaplexMetadata(account.data)
  if (read.metadata !== null && read.metadata.mint !== mint) {
    return { exists: true, metadata: null, reason: "the metadata account names another mint" }
  }
  return { exists: true, ...read }
}

function viewOf(
  client: JsonRpcClient,
  mint: string,
  account: SolanaAccount | null,
  metadata: SolanaAccount | null,
): MintView {
  const facts = mintFactsOf(client, METHOD, mint, account)
  const authority = authoritySchema.safeParse(account?.parsed?.info)
  if (!authority.success) throw unreadable(client, METHOD, "a token mint")
  const metaplex = metaplexOf(mint, metadata)
  const token2022 = token2022Metadata(facts.extensions)
  return {
    mint,
    facts,
    mintAuthority: authority.data.mintAuthority ?? null,
    metaplex,
    token2022,
    label: tokenLabel(facts, metaplex.metadata, token2022.metadata),
  }
}

/**
 * Each of `mints` with its Token Metadata account, in order, read together at the read's slot (the mints and their
 * metadata addresses go in requests of 100, one after another). A mint that is not a token mint, or whose account
 * cannot be read, is the `ToolError` that says so in its place, so that a list of mints survives one bad entry.
 */
export async function readMints(
  client: JsonRpcClient,
  read: SlotRead,
  mints: readonly string[],
): Promise<(MintView | ToolError)[]> {
  const accounts = await readAccounts(
    client,
    read,
    mints.flatMap((mint) => [mint, metadataAddress(mint)]),
    { encoding: "jsonParsed" },
  )
  return mints.map((mint, index) => {
    try {
      return viewOf(client, mint, accounts[index * 2] ?? null, accounts[index * 2 + 1] ?? null)
    } catch (error) {
      if (error instanceof ToolError) return error
      throw error
    }
  })
}

/** The one mint `mint` with its Token Metadata account, read as {@link readMints} does; a mint that cannot be read throws the `ToolError` that says why. */
export async function readMint(client: JsonRpcClient, read: SlotRead, mint: string): Promise<MintView> {
  const [view] = await readMints(client, read, [mint])
  if (view instanceof ToolError) throw view
  return view as MintView
}
