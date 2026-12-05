import { ToolError } from "../errors"
import { candidateDetails } from "./candidates"
import { ANSWER, DEX_PREFIX_SEPARATOR } from "./listing.shared"
import type { PerpDexListing, PerpMarket } from "./listing.perps"
import { PAIR_SEPARATOR } from "./resolve.spot"
import { cutText, echoText } from "./text"
import type { Venue } from "./venue"

/** The name that marks a spot pair: `@N`, or `BASE/QUOTE` with a slash. */
const SPOT_INDEX_MARK = "@"

/** Whether `coin` is written as a spot pair (`@107`, `PURR/USDC`) and not as a perp. */
export function isSpotName(coin: string): boolean {
  return coin.startsWith(SPOT_INDEX_MARK) || coin.includes(PAIR_SEPARATOR)
}

/** Where a perp is found: the builder dex that lists it (`null` for the venue's own) and its name there (`xyz:GOLD`). */
export type PerpTarget = { dex: string | null; name: string }

/**
 * The perp `coin` names, with `dex` as the argument that may also name its dex: `BTC` is of the own dex, `xyz:GOLD` of
 * `xyz`, and a bare `GOLD` with `dex` `xyz` is `xyz:GOLD`. A prefix that names another dex than `dex`, and an empty
 * dex or coin around the separator, are `invalid_argument`. It makes no request.
 */
export function perpTarget(coin: string, dex: string | undefined): PerpTarget {
  const at = coin.indexOf(DEX_PREFIX_SEPARATOR)
  if (at < 0)
    return dex === undefined ? { dex: null, name: coin } : { dex, name: `${dex}${DEX_PREFIX_SEPARATOR}${coin}` }
  const prefix = coin.slice(0, at)
  if (prefix === "" || at === coin.length - 1) {
    throw new ToolError(
      "invalid_argument",
      `A market of a builder dex is named <dex>${DEX_PREFIX_SEPARATOR}<COIN>, not "${echoText(coin)}".`,
    )
  }
  if (dex !== undefined && dex !== prefix) {
    throw new ToolError(
      "invalid_argument",
      `The coin "${echoText(coin)}" is a market of dex "${echoText(prefix)}", not of dex "${echoText(dex)}"; make them agree or leave \`dex\` out.`,
    )
  }
  return { dex: prefix, name: coin }
}

/**
 * The market of `listing` named exactly `name`. One that is not there is `not_found`, listing the names that differ
 * only in case (`details.candidates`); a name the dex lists twice cannot be told apart, which is unexpected.
 */
export function findPerpMarket(venue: Venue, listing: PerpDexListing, name: string): PerpMarket {
  const matches = listing.markets.filter((market) => market.coin === name)
  if (matches.length > 1) throw venue.unexpected(ANSWER.markets)
  const [market] = matches
  if (market) return market
  const lower = name.toLowerCase()
  const candidates = listing.markets.flatMap((entry) =>
    entry.coin.toLowerCase() === lower ? [cutText(entry.coin)] : [],
  )
  throw new ToolError(
    "not_found",
    `No perp market "${echoText(name)}" on ${venue.network.name}; method markets lists them.`,
    { details: candidateDetails(candidates) },
  )
}
