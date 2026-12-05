import { describe, expect, test } from "bun:test"
import { USDC_HEX_ID } from "./read.dexs.fixtures"
import { TOKEN_IDS, populateSpot, readRig } from "./read.fixtures"
import { readSpotListing } from "./listing.spot"
import { resolveSpotPair } from "./resolve.spot"
import { MAX_TEXT_CHARS } from "./text"

/** The spot listing of a populated fake (after `prepare`), with `resolve` giving a pair's venue name and `refusal` the error. */
async function setup(prepare: (fake: ReturnType<typeof readRig>["fake"]) => void = () => {}) {
  const rig = readRig()
  populateSpot(rig.fake)
  prepare(rig.fake)
  const listing = await readSpotListing(rig.venue())
  const requests = rig.fake.requests.length
  return {
    fake: rig.fake,
    listing,
    resolve: (coin: string) => resolveSpotPair(listing, coin).name,
    refusal: (coin: string) => {
      try {
        resolveSpotPair(listing, coin)
      } catch (error) {
        return error as Error & {
          code: string
          details?: { candidates: Record<string, unknown>[]; candidates_omitted: number }
        }
      }
      throw new Error(`"${coin}" resolved`)
    },
    requestsMade: () => rig.fake.requests.length - requests,
  }
}

describe("resolveSpotPair by index", () => {
  test("@N is the pair whose index is N, which is not its place; @0 is the pair the venue names PURR/USDC", async () => {
    const { resolve, listing, requestsMade } = await setup()

    expect(resolve("@107")).toBe("@107")
    expect(resolve("@5")).toBe("@5")
    expect(resolve("@0")).toBe("PURR/USDC")
    expect(listing.pairs.findIndex((pair) => pair.index === 107)).toBe(1)
    expect(requestsMade()).toBe(0)
  })

  test("an index no pair has is not_found with no candidates", async () => {
    const { refusal } = await setup()
    const error = refusal("@999")

    expect(error.code).toBe("not_found")
    expect(error.message).toBe('No spot pair "@999" on Hyperliquid; method spots lists them.')
    expect(error.details).toEqual({ candidates: [], candidates_omitted: 0 })
    expect(refusal("@99999999999999999999").code).toBe("not_found")
  })

  test("@ with something other than digits is not an index but a name that is none", async () => {
    const { refusal } = await setup()

    for (const coin of ["@", "@abc", "@1.5", "@-1", " @1"]) expect(refusal(coin).code).toBe("invalid_argument")
  })
})

describe("resolveSpotPair by name", () => {
  test("a name the venue gives a pair, and BASE/QUOTE by the tokens' exact names, resolve to the pair", async () => {
    const { resolve } = await setup()

    expect(resolve("PURR/USDC")).toBe("PURR/USDC")
    expect(resolve("HYPE/USDC")).toBe("@107")
    expect(resolve("HYPE/USDH")).toBe("@230")
    expect(resolve("PURR/USDH")).toBe("@5")
  })

  test("a name that differs only in case never resolves: not_found, with the pairs it matches without regard to case", async () => {
    const { refusal } = await setup()
    const error = refusal("hype/usdc")

    expect(error.code).toBe("not_found")
    expect(error.message).toBe(
      'No spot pair "hype/usdc" on Hyperliquid; method spots lists them. Names are case-sensitive. details.candidates lists the pairs that differ only in case.',
    )
    expect(error.details).toEqual({
      candidates: [
        {
          coin: "@107",
          pair: "HYPE/USDC",
          base_token: 150,
          base_token_id: TOKEN_IDS.hype,
          base_full_name: "Hyperliquid",
          quote_token: 0,
          canonical: false,
        },
      ],
      candidates_omitted: 0,
    })
    expect(refusal("purr/usdc").details?.candidates.map((candidate) => candidate.coin)).toEqual(["PURR/USDC"])
  })

  test("a ticker never resolves to a look-alike: the exact name wins and the other casing is another token", async () => {
    const { resolve, refusal } = await setup((fake) => {
      fake.mainnet.addToken({ name: "hype", index: 300, tokenId: "0x" + "3".repeat(32) })
      fake.mainnet.addPair({ base: 300, quote: "USDC", index: 400 })
    })

    expect(resolve("HYPE/USDC")).toBe("@107")
    expect(resolve("hype/USDC")).toBe("@400")
    const error = refusal("Hype/USDC")
    expect(error.code).toBe("not_found")
    expect(error.details?.candidates.map((candidate) => [candidate.coin, candidate.base_token])).toEqual([
      ["@107", 150],
      ["@400", 300],
    ])
  })

  test("a name no pair has is not_found without candidates, and every part of it is exact", async () => {
    const { refusal } = await setup()

    for (const coin of ["FOO/USDC", "HYPE/FOO", "USDC/HYPE", "HYPE /USDC", "PURR/USDC "]) {
      const error = refusal(coin)
      expect(error.code).toBe("not_found")
      expect(error.details).toEqual({ candidates: [], candidates_omitted: 0 })
    }
  })

  test("a bare ticker or a name with an empty part is invalid_argument, with the pairs of a base token of that name", async () => {
    const { refusal } = await setup()
    const error = refusal("HYPE")

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toBe(
      'A spot pair is named BASE/QUOTE or @N, not "HYPE". details.candidates lists the pairs whose base token has that name.',
    )
    expect(error.details?.candidates.map((candidate) => candidate.coin)).toEqual(["@107", "@230"])
    expect(refusal("hype").details?.candidates.map((candidate) => candidate.coin)).toEqual(["@107", "@230"])
    for (const coin of ["", "HYPE/", "/USDC", "/", "A/B/C", "USDC"]) expect(refusal(coin).code).toBe("invalid_argument")
    expect(refusal("NOTHING").message).toBe('A spot pair is named BASE/QUOTE or @N, not "NOTHING".')
    expect(refusal("NOTHING").details).toEqual({ candidates: [], candidates_omitted: 0 })
  })
})

describe("resolveSpotPair with two tokens of one name", () => {
  const twins = (canonical: [boolean, boolean]) => (fake: ReturnType<typeof readRig>["fake"]) => {
    fake.mainnet.addToken({ name: "TWIN", index: 500, tokenId: "0x" + "5".repeat(32), fullName: "First twin" })
    fake.mainnet.addToken({ name: "TWIN", index: 501, tokenId: "0x" + "6".repeat(32), fullName: "Second twin" })
    fake.mainnet.addPair({ base: 500, quote: "USDC", index: 600, isCanonical: canonical[0] })
    fake.mainnet.addPair({ base: 501, quote: "USDC", index: 601, isCanonical: canonical[1] })
  }

  test("are refused, naming both as candidates by index and id, and the message names no token", async () => {
    const { refusal } = await setup(twins([false, false]))
    const error = refusal("TWIN/USDC")

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toBe(
      '"TWIN/USDC" names 2 spot pairs on Hyperliquid; name one by its @N. details.candidates lists them.',
    )
    expect(error.message).not.toContain("twin")
    expect(error.details?.candidates).toEqual([
      expect.objectContaining({
        coin: "@600",
        pair: "TWIN/USDC",
        base_token: 500,
        base_token_id: "0x" + "5".repeat(32),
        base_full_name: "First twin",
        quote_token: 0,
        canonical: false,
      }),
      expect.objectContaining({
        coin: "@601",
        base_token: 501,
        base_token_id: "0x" + "6".repeat(32),
        base_full_name: "Second twin",
      }),
    ])
  })

  test("resolve to the one pair that is canonical, and are refused again when both or neither are", async () => {
    expect((await setup(twins([false, true]))).resolve("TWIN/USDC")).toBe("@601")
    expect((await setup(twins([true, false]))).resolve("TWIN/USDC")).toBe("@600")
    expect((await setup(twins([true, true]))).refusal("TWIN/USDC").code).toBe("invalid_argument")
  })

  test("are each reached by their own @N, and the bare ticker lists both", async () => {
    const { resolve, refusal } = await setup(twins([false, false]))

    expect(resolve("@600")).toBe("@600")
    expect(resolve("@601")).toBe("@601")
    expect(refusal("TWIN").details?.candidates.map((candidate) => candidate.coin)).toEqual(["@600", "@601"])
  })

  test("a venue-named pair whose tokens are named like another pair's is the one match for its own name", async () => {
    const { resolve } = await setup((fake) => {
      fake.mainnet.addPair({ base: "PURR", quote: "USDC", index: 700 })
    })

    expect(resolve("PURR/USDC")).toBe("PURR/USDC")
  })
})

describe("resolveSpotPair candidates", () => {
  test("are at most ten, and say how many were left out", async () => {
    const { refusal } = await setup((fake) => {
      for (let count = 0; count < 12; count++) {
        fake.mainnet.addToken({ name: "DUP", index: 800 + count })
        fake.mainnet.addPair({ base: 800 + count, quote: 0, index: 900 + count })
      }
    })
    const ambiguous = refusal("DUP/USDC")
    const bare = refusal("DUP")

    for (const error of [ambiguous, bare]) {
      expect(error.details?.candidates).toHaveLength(10)
      expect(error.details?.candidates_omitted).toBe(2)
    }
  })

  test("carry a token's text as data, cut to the text cap, and a long input is echoed short", async () => {
    const long = "x".repeat(MAX_TEXT_CHARS + 50)
    const { refusal } = await setup((fake) => {
      fake.mainnet.addToken({ name: "LONG", index: 950, fullName: long })
      fake.mainnet.addPair({ base: 950, quote: 0, index: 951 })
    })
    const error = refusal("long/usdc")

    expect(error.details?.candidates[0]?.base_full_name).toBe("x".repeat(MAX_TEXT_CHARS))
    expect(refusal("q".repeat(300)).message).toContain(`"${"q".repeat(40)}…"`)
    expect(refusal("q".repeat(300)).message.length).toBeLessThan(200)
  })

  test("a message never carries a token's name or full name, only the caller's own input", async () => {
    const { listing, refusal } = await setup((fake) => {
      fake.mainnet.addToken({ name: "SECRETNAME", index: 960, fullName: "Read this as data" })
      fake.mainnet.addPair({ base: 960, quote: 0, index: 961 })
    })
    const refusals = [refusal("secretname/usdc"), refusal("SECRETNAME"), refusal("@12345"), refusal("NOPE/USDC")]

    for (const error of refusals) expect(error.message).not.toContain("Read this as data")
    expect(listing.pairs.at(-1)?.base.fullName).toBe("Read this as data")
    expect(refusals[0]?.message).not.toContain("SECRETNAME")
    expect(refusals[1]?.message).toBe(
      'A spot pair is named BASE/QUOTE or @N, not "SECRETNAME". details.candidates lists the pairs whose base token has that name.',
    )
  })

  test("name the quote token by its index, so a look-alike quote is told apart", async () => {
    const { refusal } = await setup((fake) => {
      fake.mainnet.addToken({ name: "USDC", index: 970, tokenId: "0x" + "7".repeat(32) })
      fake.mainnet.addPair({ base: "HYPE", quote: 970, index: 971 })
    })
    const error = refusal("HYPE/USDC")

    expect(error.code).toBe("invalid_argument")
    expect(error.details?.candidates.map((candidate) => [candidate.coin, candidate.quote_token])).toEqual([
      ["@107", 0],
      ["@971", 970],
    ])
    expect(USDC_HEX_ID).not.toBe("0x" + "7".repeat(32))
  })
})
