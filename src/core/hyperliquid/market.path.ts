import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { PATH_SEPARATOR } from "../write/bounds"
import { DEX_PREFIX_SEPARATOR } from "./listing.shared"
import type { ResolvedMarket } from "./resolve"

const PERP = "perp"
const DEX = "dex"
const SPOT = "spot"
const SPOT_MARK = "@"

/**
 * The path a grant's `market` bound is measured as, from the broadest part to the narrowest, so a grant can name one
 * market, one builder dex, every perp or a whole network:
 *
 * - `<network>/perp/<coin>` for a perp of the venue's own dex (`testnet/perp/BTC`);
 * - `<network>/dex/<dex name>/<coin without its "<dex>:" prefix>` for a perp of a builder dex (`mainnet/dex/xyz/GOLD`);
 * - `<network>/spot/@<pair index>` for a spot pair, by its index and never by its ticker, which look-alikes share.
 *
 * Names are the venue's, case included. A name that holds the separator would read as two parts, so it is refused
 * as `invalid_argument` rather than measured as a path it is not.
 */
export function marketPath(network: HyperliquidNetworkKey, market: ResolvedMarket): string {
  if (market.kind === "spot") return [network, SPOT, `${SPOT_MARK}${market.pair.index}`].join(PATH_SEPARATOR)
  const { name } = market.dex
  const prefix = name === null ? "" : `${name}${DEX_PREFIX_SEPARATOR}`
  const coin = market.coin.startsWith(prefix) ? market.coin.slice(prefix.length) : market.coin
  if (coin.includes(PATH_SEPARATOR) || name?.includes(PATH_SEPARATOR)) {
    throw new ToolError(
      "invalid_argument",
      `The venue names this market with a "${PATH_SEPARATOR}", which a grant cannot tell from two parts of a path; it cannot be canceled through a grant.`,
    )
  }
  return name === null ? [network, PERP, coin].join(PATH_SEPARATOR) : [network, DEX, name, coin].join(PATH_SEPARATOR)
}
