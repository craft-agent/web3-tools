import { formatAmount } from "../amount"
import { SOLANA_PROGRAMS, solanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { TESTNET_PRICE, type Price } from "../prices/schema"
import { solanaTokenPrices } from "../prices/solana"
import { solanaClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { parseSolanaAddress } from "./address"
import { tokenStandardName } from "./metadata"
import { readMint, type MintView } from "./read.mint"
import { MAX_EXTENSIONS, type TokenResult } from "./read.token.schema"
import { boundedValue, cutChars, type Cut } from "./read.text"
import { addressUrl } from "./send.lookup"
import { SlotRead, slotSummary } from "./slot"

/** What `token` takes: the cluster's key and the mint, both optional until the method needs them. */
export type TokenArgs = { chain?: string; token?: string }

type Metadata = TokenResult["metadata"]

/** The token programs, as a result names them. */
export const TOKEN_PROGRAM_LABELS = {
  [SOLANA_PROGRAMS.tokenProgram]: "Token",
  [SOLANA_PROGRAMS.token2022Program]: "Token-2022",
} as const

/** The token program at `address`, named as a result names it. */
export function tokenProgramOf(address: string): TokenResult["program"] {
  return { name: TOKEN_PROGRAM_LABELS[address as keyof typeof TOKEN_PROGRAM_LABELS], address }
}

/**
 * The metadata a result shows: the mint's own Token-2022 metadata, else its Token Metadata account, with what could not
 * be read said in `notRead`. `status` says why there is none: `none` only where neither exists.
 */
function metadataOf(view: MintView): {
  metadata: Metadata
  status: TokenResult["metadata_status"]
  notRead: string[]
  cuts: Cut[]
} {
  const { token2022: own, metaplex } = view
  const notRead = [
    ...(own.reason === null ? [] : [`The Token-2022 metadata was not read: ${own.reason}.`]),
    ...(metaplex.reason === null ? [] : [`The Token Metadata account was not read: ${metaplex.reason}.`]),
  ]
  if (own.metadata !== null) {
    const { name, symbol, uri, updateAuthority, cuts } = own.metadata
    const metadata = {
      source: "token_2022" as const,
      name,
      symbol,
      uri,
      update_authority: updateAuthority,
      is_mutable: updateAuthority !== null,
      token_standard: null,
      collection: null,
    }
    return { metadata, status: null, notRead, cuts }
  }
  if (metaplex.metadata !== null) {
    const { name, symbol, uri, updateAuthority, isMutable, tokenStandard, collection, cuts } = metaplex.metadata
    const metadata = {
      source: "metaplex" as const,
      name,
      symbol,
      uri,
      update_authority: updateAuthority,
      is_mutable: isMutable,
      token_standard: tokenStandard === null ? null : { code: tokenStandard, name: tokenStandardName(tokenStandard) },
      collection,
    }
    return { metadata, status: null, notRead, cuts }
  }
  const nothing = !metaplex.exists && own.reason === null
  return { metadata: null, status: nothing ? "none" : "not_read", notRead, cuts: [] }
}

function extensionsOf(view: MintView, cuts: Cut[]): Pick<TokenResult, "extensions" | "extensions_omitted"> {
  const listed = view.facts.extensions.slice(0, MAX_EXTENSIONS)
  return {
    extensions: listed.map(({ name, state }) => ({
      name: cutChars(name, `extensions.${name}`, cuts),
      state: boundedValue(state, `extensions.${name}`, cuts) as Record<string, unknown>,
    })),
    extensions_omitted: view.facts.extensions.length - listed.length,
  }
}

/**
 * What the token mint is, read at one slot together with its Token Metadata account: its token program, decimals,
 * supply, mint and freeze authorities, Token-2022 extensions (at most 30, text in them cut to 200 characters),
 * metadata (the mint's own Token-2022 metadata, else the Token Metadata account) and price (CoinGecko, or Jupiter where
 * CoinGecko has none; none on a devnet). `metadata` is null with `none` only where neither exists, and `not_read` where
 * one does and could not be read. An address that is not a token mint is `invalid_argument`: a compressed NFT or a Core
 * asset has no SPL mint.
 */
export async function readToken(args: TokenArgs, ctx: ToolContext, deps: RpcDeps): Promise<TokenResult> {
  if (args.chain === undefined || args.token === undefined) {
    throw new ToolError("invalid_argument", 'Method "token" needs `chain` and `token`.')
  }
  const chain = solanaChain(args.chain)
  const mint = parseSolanaAddress(args.token, "token")
  const priceDeps = { ...deps, signal: ctx.signal }
  const read = new SlotRead({ signal: ctx.signal })
  const view = await readMint(solanaClient(chain, priceDeps), read, mint)
  const slot = slotSummary(read)
  const [price] = chain.testnet ? [TESTNET_PRICE] : await solanaTokenPrices([mint], priceDeps)
  const { facts } = view
  const { metadata, status, notRead, cuts } = metadataOf(view)
  const truncated = cuts.map((cut) => ({ ...cut, path: `metadata.${cut.path}` }))
  const extensions = extensionsOf(view, truncated)
  return {
    chain: chain.key,
    token: mint,
    slot,
    program: tokenProgramOf(facts.program),
    decimals: facts.decimals,
    supply: { raw: String(facts.supply), formatted: formatAmount(facts.supply, facts.decimals) },
    mint_authority: view.mintAuthority,
    freeze_authority: facts.freezeAuthority,
    ...extensions,
    metadata,
    metadata_status: status,
    price: price as Price,
    explorer: addressUrl(chain, mint),
    truncated,
    not_read: notRead,
  }
}
