import { ToolError } from "../errors"

/** The venue's own dex numbers its perps from 0; the ids from this one up belong to spot pairs. */
export const SPOT_ASSET_BASE = 10_000

/** A builder dex's asset ids start here, for the dex at index 0 (which is never a builder dex). */
export const BUILDER_ASSET_BASE = 100_000

/** The ids a dex holds: a builder dex at index `n` owns `BUILDER_ASSET_BASE + n × ASSET_IDS_PER_DEX` upward. */
export const ASSET_IDS_PER_DEX = 10_000

function checkIndex(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ToolError("internal_error", `A Hyperliquid ${what} is a whole number from 0, not ${value}.`)
  }
}

/**
 * The asset id of the perp at `index` in the universe of the dex at `dexIndex` (its place in the venue's dex list,
 * 0 for the venue's own dex): the index itself on the own dex, else `100000 + dexIndex × 10000 + index`. An index
 * that does not fit the dex's block of ids would read as another asset, so it is an internal error.
 */
export function perpAssetId(dexIndex: number, index: number): number {
  checkIndex(dexIndex, "dex index")
  checkIndex(index, "market index")
  if (index >= ASSET_IDS_PER_DEX) {
    throw new ToolError("internal_error", `A Hyperliquid market index is below ${ASSET_IDS_PER_DEX}, not ${index}.`)
  }
  return dexIndex === 0 ? index : BUILDER_ASSET_BASE + dexIndex * ASSET_IDS_PER_DEX + index
}

/** Whether `asset` is a perp's id (the venue's own dex's, or a builder dex's) and not a spot pair's, which lie between. */
export function isPerpAsset(asset: number): boolean {
  return asset < SPOT_ASSET_BASE || asset >= BUILDER_ASSET_BASE
}

/** The asset id of the spot pair at `pairIndex` in the spot universe: `10000 + pairIndex`. */
export function spotAssetId(pairIndex: number): number {
  checkIndex(pairIndex, "spot pair index")
  return SPOT_ASSET_BASE + pairIndex
}
