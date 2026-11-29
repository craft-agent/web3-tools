import { base58 } from "@scure/base"
import { z } from "zod"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { ToolError } from "../errors"
import { SOLANA_ADDRESS_BYTES } from "./address"
import { cutChars, type Cut } from "./read.text"
import type { MintFacts, TokenExtension } from "./reads.token"
import { METADATA_V1_KEY, MetadataReader, TOKEN_STANDARDS } from "./token-rules"

/** The most creators of a Metaplex account a result lists; Token Metadata allows 5. */
export const MAX_CREATORS = 5

/** The name of the Token-2022 extension that holds a mint's own metadata. */
const TOKEN_METADATA_EXTENSION = "tokenMetadata"

/** Token Metadata's token standards by their number, as a result names them. */
const TOKEN_STANDARD_NAMES: Readonly<Record<number, string>> = {
  [TOKEN_STANDARDS.nonFungible]: "non_fungible",
  [TOKEN_STANDARDS.fungibleAsset]: "fungible_asset",
  [TOKEN_STANDARDS.fungible]: "fungible",
  [TOKEN_STANDARDS.nonFungibleEdition]: "non_fungible_edition",
  [TOKEN_STANDARDS.programmableNonFungible]: "programmable_non_fungible",
  [TOKEN_STANDARDS.programmableNonFungibleEdition]: "programmable_non_fungible_edition",
}

/** One creator of a Metaplex account. */
export type MetaplexCreator = { address: string; verified: boolean; share: number }

/** A Token Metadata `Metadata` account in full; every text is cut to 200 characters, each cut listed in `cuts`. */
export type MetaplexMetadata = {
  updateAuthority: string
  mint: string
  name: string
  symbol: string
  uri: string
  sellerFeeBasisPoints: number
  /** At most {@link MAX_CREATORS}. */
  creators: MetaplexCreator[]
  creatorsOmitted: number
  primarySaleHappened: boolean
  isMutable: boolean
  /** `null` for an account made before the field existed, or with `None`. */
  editionNonce: number | null
  /** The number of the token standard; `null` for an account made before it existed, or with `None`. */
  tokenStandard: number | null
  collection: { key: string; verified: boolean } | null
  cuts: Cut[]
}

/** A mint's own Token-2022 metadata (the `tokenMetadata` extension); every text is cut to 200 characters. */
export type Token2022Metadata = {
  updateAuthority: string | null
  mint: string
  name: string
  symbol: string
  uri: string
  cuts: Cut[]
}

/** What reading metadata gave: the metadata, or why the data could not be read (`reason`); neither for an extension that is not there. */
export type MetadataRead<T> = { metadata: T | null; reason: string | null }

/** Where a token's name and symbol come from, and what they are. */
export type TokenLabel = { name: string | null; symbol: string | null; source: "metaplex" | "token_2022" | null }

/** The label of a mint that declares none, or that nothing was read for. */
export const NO_LABEL: TokenLabel = { name: null, symbol: null, source: null }

const token2022StateSchema = z.object({
  updateAuthority: z.string().nullish(),
  mint: z.string(),
  name: z.string(),
  symbol: z.string(),
  uri: z.string(),
})

function notMetadata(key: number): ToolError {
  return new ToolError("upstream_error", `The account is not a Token Metadata account (its key is ${key}).`)
}

function address(reader: MetadataReader): string {
  return base58.encode(reader.take(SOLANA_ADDRESS_BYTES))
}

/** A Borsh string with its trailing NULs (the program pads to a fixed length) trimmed, and cut to 200 characters. */
function text(reader: MetadataReader, path: string, cuts: Cut[]): string {
  return cutChars(reader.string().replace(/\0+$/, ""), path, cuts)
}

function creatorsOf(reader: MetadataReader): { listed: MetaplexCreator[]; omitted: number } {
  const listed: MetaplexCreator[] = []
  if (!reader.isSome()) return { listed, omitted: 0 }
  const count = reader.u32()
  for (let index = 0; index < count; index++) {
    const creator = { address: address(reader), verified: reader.isSome(), share: reader.u8() }
    if (listed.length < MAX_CREATORS) listed.push(creator)
  }
  return { listed, omitted: count - listed.length }
}

/** An optional field at the end of an account that may stop before it: `null` where the data ends, or has `None`. */
function optionalTail<T>(reader: MetadataReader, read: () => T): T | null {
  return !reader.atEnd && reader.isSome() ? read() : null
}

function readMetaplex(reader: MetadataReader): MetaplexMetadata {
  const key = reader.u8()
  if (key !== METADATA_V1_KEY) throw notMetadata(key)
  const cuts: Cut[] = []
  const updateAuthority = address(reader)
  const mint = address(reader)
  const name = text(reader, "name", cuts)
  const symbol = text(reader, "symbol", cuts)
  const uri = text(reader, "uri", cuts)
  const sellerFeeBasisPoints = reader.u16()
  const creators = creatorsOf(reader)
  const primarySaleHappened = reader.isSome()
  const isMutable = reader.isSome()
  const editionNonce = optionalTail(reader, () => reader.u8())
  const tokenStandard = optionalTail(reader, () => reader.u8())
  const collection = optionalTail(reader, () => ({ verified: reader.isSome(), key: address(reader) }))
  return {
    updateAuthority,
    mint,
    name,
    symbol,
    uri,
    sellerFeeBasisPoints,
    creators: creators.listed,
    creatorsOmitted: creators.omitted,
    primarySaleHappened,
    isMutable,
    editionNonce,
    tokenStandard,
    collection: collection === null ? null : { key: collection.key, verified: collection.verified },
    cuts,
  }
}

/**
 * The Token Metadata `Metadata` account `data` in full: key (`MetadataV1`), update authority, mint, name, symbol and URI
 * (trailing NULs trimmed, each cut to 200 characters), seller fee, creators (at most 5, the rest counted), primary
 * sale, is mutable, edition nonce, token standard and collection, the last three `null` where an older account stops
 * before them. Data that is another account, ends in the middle of a field or has a flag that is neither 0 nor 1 never
 * throws: it is `{ metadata: null, reason }`.
 */
export function parseMetaplexMetadata(data: Uint8Array): MetadataRead<MetaplexMetadata> {
  try {
    return { metadata: readMetaplex(new MetadataReader(data)), reason: null }
  } catch (error) {
    if (!(error instanceof ToolError)) throw error
    return { metadata: null, reason: error.message }
  }
}

/**
 * The `tokenMetadata` extension of a Token-2022 mint, as the node parsed it: update authority, mint, name, symbol and
 * URI, each text cut to 200 characters. A mint without the extension is `{ metadata: null, reason: null }`; one whose
 * state is not what the node writes is `{ metadata: null, reason }`.
 */
export function token2022Metadata(extensions: readonly TokenExtension[]): MetadataRead<Token2022Metadata> {
  const extension = extensions.find(({ name }) => name === TOKEN_METADATA_EXTENSION)
  if (extension === undefined) return { metadata: null, reason: null }
  const state = token2022StateSchema.safeParse(extension.state)
  if (!state.success)
    return { metadata: null, reason: `its ${TOKEN_METADATA_EXTENSION} extension has a state this tool cannot read` }
  const cuts: Cut[] = []
  const { updateAuthority, mint } = state.data
  return {
    metadata: {
      updateAuthority: updateAuthority ?? null,
      mint,
      name: cutChars(state.data.name, "name", cuts),
      symbol: cutChars(state.data.symbol, "symbol", cuts),
      uri: cutChars(state.data.uri, "uri", cuts),
      cuts,
    },
    reason: null,
  }
}

/** The name a token standard's number goes by in a result; `null` for a number Token Metadata does not name. */
export function tokenStandardName(code: number): string | null {
  return TOKEN_STANDARD_NAMES[code] ?? null
}

/**
 * The name and symbol of a token: its own Token-2022 metadata (only on a Token-2022 mint) when it names something,
 * else the Metaplex account's; `null` and no source when neither does. Both are data the mint's creator chose.
 */
export function tokenLabel(
  mint: MintFacts,
  metaplex: MetaplexMetadata | null,
  token2022: Token2022Metadata | null,
): TokenLabel {
  const own = mint.program === SOLANA_PROGRAMS.token2022Program ? token2022 : null
  const sources = [
    ...(own === null ? [] : [{ source: "token_2022" as const, name: own.name, symbol: own.symbol }]),
    ...(metaplex === null ? [] : [{ source: "metaplex" as const, name: metaplex.name, symbol: metaplex.symbol }]),
  ]
  const named = sources.find(({ name, symbol }) => name !== "" || symbol !== "")
  if (named === undefined) return NO_LABEL
  return { name: named.name || null, symbol: named.symbol || null, source: named.source }
}
