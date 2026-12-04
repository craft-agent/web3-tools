import { ToolError, type ErrorDetails } from "../errors"
import { candidateDetails } from "./candidates"
import { pairLabel, type SpotListing, type SpotPair } from "./listing.spot"
import { cutText, echoText } from "./text"

/** A pair named by its own index: `@` and digits. */
const INDEX_NAME = /^@(\d+)$/

/** The separator between the two tokens' names of a pair. */
export const PAIR_SEPARATOR = "/"

/** A pair offered to the caller to choose from; the token text in it is data, cut. */
function candidateOf(pair: SpotPair): ErrorDetails {
  return {
    coin: cutText(pair.name),
    pair: pairLabel(pair),
    base_token: pair.base.index,
    base_token_id: pair.base.tokenId,
    base_full_name: pair.base.fullName === null ? null : cutText(pair.base.fullName),
    quote_token: pair.quote.index,
    canonical: pair.canonical,
  }
}

/** An error with `pairs` as its candidates; its message names the caller's input at most, never a token. */
function refusal(code: "not_found" | "invalid_argument", message: string, pairs: readonly SpotPair[]): ToolError {
  return new ToolError(code, message, { details: candidateDetails(pairs.map(candidateOf)) })
}

function hint(pairs: readonly SpotPair[], what: string): string {
  return pairs.length > 0 ? ` details.candidates lists ${what}.` : ""
}

/** Whether `pair` is `base`/`quote` by its tokens' names, or is named `name` by the venue; case counts. */
function isNamed(pair: SpotPair, name: string, base: string, quote: string): boolean {
  return pair.name === name || (pair.base.name === base && pair.quote.name === quote)
}

/** Whether `pair` is named like `name` or `base`/`quote` once case is ignored. */
function isNamedLike(pair: SpotPair, name: string, base: string, quote: string): boolean {
  return (
    pair.name.toLowerCase() === name.toLowerCase() ||
    (pair.base.name.toLowerCase() === base.toLowerCase() && pair.quote.name.toLowerCase() === quote.toLowerCase())
  )
}

/**
 * The spot pair `coin` names, from a listing already read (no request):
 *
 * 1. `@N` is the pair whose `index` is N (`@0` is the pair the venue names `PURR/USDC`); none is `not_found`.
 * 2. `BASE/QUOTE` is the pair the venue itself names so, or whose tokens' names are `BASE` and `QUOTE` exactly, case
 *    included. One match is the answer; several are the one canonical pair if exactly one is, else `invalid_argument`.
 * 3. With no match it is `not_found`; a name that differs only in case never resolves, and the pairs it matches
 *    without regard to case are the candidates.
 * 4. Anything else (a bare ticker, an empty part) is `invalid_argument`, with the pairs whose base token has that
 *    name, without regard to case, as candidates.
 *
 * Every refusal lists its candidates in `details` (at most 10, and how many were left out). A ticker is never
 * resolved to another token's look-alike, and no message carries a token's name.
 */
export function resolveSpotPair(listing: SpotListing, coin: string): SpotPair {
  const place = listing.network.name
  const echoed = echoText(coin)
  const index = INDEX_NAME.exec(coin)
  if (index) {
    const pair = listing.pairs.find((entry) => entry.index === Number(index[1]))
    if (pair) return pair
    throw refusal("not_found", `No spot pair "${echoed}" on ${place}; method spots lists them.`, [])
  }
  const [base, quote, ...rest] = coin.split(PAIR_SEPARATOR)
  if (!base || !quote || rest.length > 0) {
    const named = listing.pairs.filter((entry) => entry.base.name.toLowerCase() === coin.toLowerCase())
    throw refusal(
      "invalid_argument",
      `A spot pair is named BASE/QUOTE or @N, not "${echoed}".${hint(named, "the pairs whose base token has that name")}`,
      named,
    )
  }
  const matches = listing.pairs.filter((entry) => isNamed(entry, coin, base, quote))
  const [only] = matches
  if (only && matches.length === 1) return only
  if (matches.length > 1) {
    const canonical = matches.filter((entry) => entry.canonical)
    const [chosen] = canonical
    if (chosen && canonical.length === 1) return chosen
    throw refusal(
      "invalid_argument",
      `"${echoed}" names ${matches.length} spot pairs on ${place}; name one by its @N.${hint(matches, "them")}`,
      matches,
    )
  }
  const alike = listing.pairs.filter((entry) => isNamedLike(entry, coin, base, quote))
  throw refusal(
    "not_found",
    `No spot pair "${echoed}" on ${place}; method spots lists them. Names are case-sensitive.${hint(alike, "the pairs that differ only in case")}`,
    alike,
  )
}
