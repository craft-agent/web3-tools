import { parseEvmAddress } from "../evm/address"
import { perpAssetId } from "./assets"
import { MAX_DEXS, type DexsResult } from "./read.dexs.schema"
import { cutText } from "./text"
import {
  allPerpMetasAnswer,
  perpDexsAnswer,
  spotMetaAnswer,
  type PerpDexAnswer,
  type PerpMetaAnswer,
  type SpotTokenAnswer,
} from "./venue.dexs"
import type { Venue } from "./venue"

/** What the message of an answer that does not fit calls each of the three answers `dexs` reads. */
const ANSWER = { dexs: "list of dexs", markets: "list of perp markets", tokens: "list of spot tokens" } as const

/** The separator between a builder dex's name and a coin in the name of its markets (`xyz:GOLD`). */
const DEX_PREFIX_SEPARATOR = ":"

type DexView = DexsResult["dexs"][number]

/** An address the venue gave, in EIP-55 form; the venue writes them in lower case, which is taken as it is. */
function checksummed(address: string | null | undefined): string | null {
  return address === null || address === undefined ? null : parseEvmAddress(address.toLowerCase())
}

/** Whether every market name of the dex's meta fits its place: a builder dex's start with its name, the own dex's carry no prefix. */
function namesFit(dex: PerpDexAnswer | null, meta: PerpMetaAnswer): boolean {
  const prefix = dex === null ? null : `${dex.name}${DEX_PREFIX_SEPARATOR}`
  return meta.universe.every((market) =>
    prefix === null ? !market.name.includes(DEX_PREFIX_SEPARATOR) : market.name.startsWith(prefix),
  )
}

function describeDex(
  venue: Venue,
  dex: PerpDexAnswer | null,
  index: number,
  meta: PerpMetaAnswer,
  tokens: ReadonlyMap<number, SpotTokenAnswer>,
): DexView {
  if (!namesFit(dex, meta)) throw venue.unexpected(ANSWER.markets)
  const collateral = tokens.get(meta.collateralToken)
  if (!collateral) throw venue.unexpected(ANSWER.tokens)
  return {
    index,
    name: dex && cutText(dex.name),
    full_name: dex && cutText(dex.fullName),
    own: dex === null,
    deployer: checksummed(dex?.deployer),
    oracle_updater: checksummed(dex?.oracleUpdater),
    fee_recipient: checksummed(dex?.feeRecipient),
    collateral: { token: collateral.index, name: cutText(collateral.name), token_id: collateral.tokenId },
    markets: meta.universe.length,
    delisted: meta.universe.filter((market) => market.isDelisted === true).length,
    first_asset: meta.universe.length > 0 ? perpAssetId(index, 0) : null,
  }
}

/** The tokens by the `index` the venue gives, which is not their place in the list; a repeated index is no listing to trust. */
function tokensByIndex(venue: Venue, tokens: readonly SpotTokenAnswer[]): Map<number, SpotTokenAnswer> {
  const byIndex = new Map<number, SpotTokenAnswer>()
  for (const token of tokens) {
    if (byIndex.has(token.index)) throw venue.unexpected(ANSWER.tokens)
    byIndex.set(token.index, token)
  }
  return byIndex
}

/**
 * The venue's perp dexs in its order, each with its deployer, collateral token and market counts. The three requests
 * (`perpDexs`, `allPerpMetas`, `spotMeta`) run together. The metas are joined to the dexs by place, the only link the
 * venue gives, so the two lists must be as long as each other and every market name must fit its dex; the collateral
 * is found among the spot tokens by its index. An answer that fails any of this is `upstream_error`, never a guess.
 */
export async function readDexs(venue: Venue): Promise<DexsResult> {
  const [dexs, metas, spot] = await Promise.all([
    venue.info({ type: "perpDexs" }, perpDexsAnswer, ANSWER.dexs),
    venue.info({ type: "allPerpMetas" }, allPerpMetasAnswer, ANSWER.markets),
    venue.info({ type: "spotMeta" }, spotMetaAnswer, ANSWER.tokens),
  ])
  if (metas.length !== dexs.length) throw venue.unexpected(ANSWER.markets)
  const tokens = tokensByIndex(venue, spot.tokens)
  const described = dexs.map((dex, index) => describeDex(venue, dex, index, metas[index] as PerpMetaAnswer, tokens))
  return {
    network: venue.network.key,
    dexs: described.slice(0, MAX_DEXS),
    dexs_omitted: Math.max(0, described.length - MAX_DEXS),
  }
}
