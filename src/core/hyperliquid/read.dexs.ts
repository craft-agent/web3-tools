import { perpAssetId } from "./assets"
import { ANSWER, checksummed, indexed, marketNamesFit } from "./listing.shared"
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

type DexView = DexsResult["dexs"][number]

function describeDex(
  venue: Venue,
  dex: PerpDexAnswer | null,
  index: number,
  meta: PerpMetaAnswer,
  tokens: ReadonlyMap<number, SpotTokenAnswer>,
): DexView {
  if (!marketNamesFit(dex && dex.name, meta.universe)) throw venue.unexpected(ANSWER.markets)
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
  const tokens = indexed(venue, spot.tokens, (token) => token.index, ANSWER.tokens)
  const described = dexs.map((dex, index) => describeDex(venue, dex, index, metas[index] as PerpMetaAnswer, tokens))
  return {
    network: venue.network.key,
    dexs: described.slice(0, MAX_DEXS),
    dexs_omitted: Math.max(0, described.length - MAX_DEXS),
  }
}
