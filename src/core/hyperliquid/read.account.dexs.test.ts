import { describe, expect, test } from "bun:test"
import type { FetchLike } from "../http/transport"
import { DEX_CONCURRENCY } from "./read.account.dexs"
import { ACCOUNT_REQUEST_TYPES, ME, interceptState, standardAccount, wrappedRig } from "./read.account.fixtures"
import { MAX_BUILDER_DEXS, MAX_DEXS_NAMED } from "./read.account.schema"
import { dexName } from "./read.dexs.fixtures"
import { MAX_TEXT_CHARS } from "./text"
import type { FakeVenue } from "./testing"

/** A result that names its unasked dexs once each stays far below what a long reason for each of 100 would take. */
const MAX_RESULT_CHARS = 10_000

const UNEXPECTED_STATE = "upstream_error: Hyperliquid answered an unexpected perp account state."
const RATE_LIMITED = "rate_limited: Hyperliquid is rate limiting calls (retry after 5 s)."

function addBuilders(fake: FakeVenue, count: number): void {
  for (let index = 0; index < count; index++) fake.mainnet.addDex({ name: dexName(index), markets: ["A"] })
}

function stateOf(fake: FakeVenue, dex: string | null): unknown {
  return fake.mainnet.account(ME.lower).perpAnswer(dex, fake.now)
}

function builderRequests(fake: FakeVenue): string[] {
  return fake.requests.flatMap((request) =>
    request.type === "clearinghouseState" && (request.body as { dex?: string }).dex !== undefined
      ? [(request.body as { dex: string }).dex]
      : [],
  )
}

describe("account reads builder dexs up to a cap", () => {
  test("asks 30 builder dexs, names the others with the count, and never reads one as empty", async () => {
    const { fake, account } = wrappedRig((fetch) => fetch)
    addBuilders(fake, MAX_BUILDER_DEXS + 5)
    const result = await account()

    expect(builderRequests(fake)).toEqual(Array.from({ length: MAX_BUILDER_DEXS }, (_, index) => dexName(index)))
    expect(result.dexs_read).toBe(1 + MAX_BUILDER_DEXS)
    expect(result.dexs_not_asked).toEqual({
      count: 5,
      names: Array.from({ length: 5 }, (_, index) => dexName(MAX_BUILDER_DEXS + index)),
    })
    expect(result.dexs_not_read).toEqual([])
    expect(result.dexs_not_read_omitted).toBe(0)
    expect(result.not_read.filter((sentence) => sentence.includes("not asked"))).toHaveLength(1)
    expect(result.not_read.join(" ")).toContain("5 builder dexs were not asked")
    expect(result.not_read.join(" ")).toContain("`dex` reads one by name")
    expect(result.dexs_empty).toBe(result.dexs_read)
  })

  test("names at most 20 of the dexs it left unasked, once each, and counts all of them", async () => {
    const { fake, account } = wrappedRig((fetch) => fetch)
    addBuilders(fake, MAX_BUILDER_DEXS + 100)
    fake.mainnet.addDex({ name: "n".repeat(MAX_TEXT_CHARS + 20) })
    const result = await account()

    expect(result.dexs_not_asked.count).toBe(101)
    expect(result.dexs_not_asked.names).toEqual(
      Array.from({ length: MAX_DEXS_NAMED }, (_, index) => dexName(MAX_BUILDER_DEXS + index)),
    )
    expect(result.dexs_not_read).toEqual([])
    expect(result.not_read.filter((sentence) => sentence.includes("not asked"))).toHaveLength(1)
    expect(JSON.stringify(result).length).toBeLessThan(MAX_RESULT_CHARS)
  })

  test("a name of a dex left unasked is cut to the text cap", async () => {
    const { fake, account } = wrappedRig((fetch) => fetch)
    addBuilders(fake, MAX_BUILDER_DEXS)
    fake.mainnet.addDex({ name: "n".repeat(MAX_TEXT_CHARS + 20) })
    const result = await account()

    expect(result.dexs_not_asked).toEqual({ count: 1, names: ["n".repeat(MAX_TEXT_CHARS)] })
  })

  test("exactly 30 builder dexs leave nothing unasked", async () => {
    const { fake, account } = wrappedRig((fetch) => fetch)
    addBuilders(fake, MAX_BUILDER_DEXS)
    const result = await account()

    expect(result.dexs_read).toBe(1 + MAX_BUILDER_DEXS)
    expect(result.dexs_not_asked).toEqual({ count: 0, names: [] })
    expect(result.dexs_not_read).toEqual([])
    expect(result.not_read).toHaveLength(1)
  })

  test("names at most 20 dexs whose read failed, with the reason, and counts the others", async () => {
    const { fake, account } = wrappedRig(
      (fetch) => (url, init) =>
        (JSON.parse(String(init.body)) as { dex?: string }).dex === undefined
          ? fetch(url, init)
          : Promise.resolve(new Response(null, { status: 429, headers: { "retry-after": "5" } })),
    )
    addBuilders(fake, MAX_BUILDER_DEXS + 3)
    const result = await account()

    expect(result.dexs_read).toBe(1)
    expect(result.dexs_not_read).toHaveLength(MAX_DEXS_NAMED)
    expect(result.dexs_not_read[0]).toEqual({ name: dexName(0), reason: RATE_LIMITED })
    expect(result.dexs_not_read_omitted).toBe(MAX_BUILDER_DEXS - MAX_DEXS_NAMED)
    expect(result.dexs_not_asked.count).toBe(3)
    expect(result.not_read.join(" ")).toContain(`${MAX_BUILDER_DEXS} builder dexs was not read`)
  })

  test("a dex beyond the cap is read when `dex` names it", async () => {
    const { fake, account } = wrappedRig((fetch) => fetch)
    addBuilders(fake, MAX_BUILDER_DEXS + 5)
    const last = dexName(MAX_BUILDER_DEXS + 4)
    fake.mainnet.account(ME.lower).addPosition(`${last}:A`, { size: "1.0" })
    const result = await account({ dex: last })

    expect(builderRequests(fake)).toEqual([last])
    expect(result.perps.map((perp) => perp.dex)).toEqual([{ index: MAX_BUILDER_DEXS + 5, name: last }])
    expect(result.dexs_not_asked).toEqual({ count: 0, names: [] })
  })

  test("a position on a dex that was asked is shown among the others of the venue's order", async () => {
    const { fake, account } = wrappedRig((fetch) => fetch)
    addBuilders(fake, 6)
    fake.mainnet
      .account(ME.lower)
      .addPosition(`${dexName(4)}:A`, { size: "1.0" })
      .addPosition(`${dexName(1)}:A`, { size: "2.0" })
    const result = await account()

    expect(result.perps.map((perp) => perp.dex.name)).toEqual([dexName(1), dexName(4)])
    expect(result.perps.map((perp) => perp.dex.index)).toEqual([2, 5])
  })
})

describe("account reads builder dexs a few at a time", () => {
  /** A `wrap` that holds each request for a turn of the event loop and counts those in flight, of the dexs only or all. */
  function countedFetch(dexsOnly: boolean): { wrap: (fetch: FetchLike) => FetchLike; peak: () => number } {
    let inFlight = 0
    let peak = 0
    const wrap =
      (fetch: FetchLike): FetchLike =>
      async (url, init) => {
        const counts = !dexsOnly || (JSON.parse(String(init.body)) as { dex?: string }).dex !== undefined
        if (counts) inFlight += 1
        peak = Math.max(peak, inFlight)
        try {
          await new Promise((resolve) => setImmediate(resolve))
          return await fetch(url, init)
        } finally {
          if (counts) inFlight -= 1
        }
      }
    return { wrap, peak: () => peak }
  }

  test("never has more than the fixed number of dex requests in flight, and asks the other reads first and together", async () => {
    const counted = countedFetch(true)
    const { fake, account } = wrappedRig(counted.wrap)
    addBuilders(fake, MAX_BUILDER_DEXS)
    await account()

    expect(counted.peak()).toBe(DEX_CONCURRENCY)
    expect(fake.requests).toHaveLength(6 + MAX_BUILDER_DEXS)
    expect(
      fake.requests
        .slice(0, 6)
        .map((request) => request.type)
        .sort(),
    ).toEqual(ACCOUNT_REQUEST_TYPES)
  })

  test("the first six reads are all in flight together", async () => {
    const counted = countedFetch(false)
    const { account } = wrappedRig(counted.wrap)
    await account()

    expect(counted.peak()).toBe(6)
  })

  test("keeps the venue's order of dexs in the result whichever answers first", async () => {
    const { fake, account } = wrappedRig((fetch) => async (url, init) => {
      const dex = (JSON.parse(String(init.body)) as { dex?: string }).dex
      if (dex === dexName(0)) await new Promise((resolve) => setImmediate(resolve))
      return fetch(url, init)
    })
    addBuilders(fake, 3)
    for (let index = 0; index < 3; index++) {
      fake.mainnet.account(ME.lower).addPosition(`${dexName(index)}:A`, { size: "1.0" })
    }
    const result = await account()

    expect(result.perps.map((perp) => perp.dex.name)).toEqual([dexName(0), dexName(1), dexName(2)])
  })
})

describe("account survives a builder dex that cannot be read", () => {
  test("a rate limit on one dex names it with the reason and leaves the other dexs intact", async () => {
    const { fake, account } = wrappedRig(
      interceptState("abc", () => new Response(null, { status: 429, headers: { "retry-after": "5" } })),
    )
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] }).addDex({ name: "abc", markets: ["OIL"] })
    standardAccount(fake)
    const result = await account()

    expect(result.dexs_not_read).toEqual([{ name: "abc", reason: RATE_LIMITED }])
    expect(result.dexs_read).toBe(2)
    expect(result.dexs_not_asked.count).toBe(0)
    expect(result.perps.map((perp) => perp.dex.name)).toEqual([null, "xyz"])
    expect(result.not_read).toHaveLength(2)
    expect(result.not_read[1]).toContain("1 builder dex was not read")
    expect(result.not_read[1]).toContain("`dexs_not_read`")
  })

  test("a dex that failed is not counted as empty", async () => {
    const { fake, account } = wrappedRig(interceptState("abc", () => Response.json(null)))
    fake.mainnet.addDex({ name: "abc", markets: ["OIL"] })
    const result = await account()

    expect(result.dexs_read).toBe(1)
    expect(result.dexs_empty).toBe(1)
    expect(result.dexs_not_read).toEqual([{ name: "abc", reason: UNEXPECTED_STATE }])
  })

  test("an answer of the wrong shape names the dex, and a position that is not a decimal is one", async () => {
    const wrong = [{ assetPositions: "none" }, {}, [], { marginSummary: {}, assetPositions: [] }]
    for (const json of wrong) {
      const { fake, account } = wrappedRig(interceptState("abc", () => Response.json(json)))
      fake.mainnet.addDex({ name: "abc", markets: ["OIL"] })
      const result = await account()

      expect(result.dexs_not_read).toEqual([{ name: "abc", reason: UNEXPECTED_STATE }])
    }
    const { fake, account } = wrappedRig(
      interceptState("abc", (venue) => {
        const state = stateOf(venue, "abc") as { assetPositions: { position: { entryPx: string } }[] }
        state.assetPositions[0]!.position.entryPx = "1e5"
        return Response.json(state)
      }),
    )
    fake.mainnet.addDex({ name: "abc", markets: ["OIL"] })
    fake.mainnet.account(ME.lower).addPosition("abc:OIL", { size: "1.0" })

    expect((await account()).dexs_not_read).toEqual([{ name: "abc", reason: UNEXPECTED_STATE }])
  })

  test("a position whose coin does not carry its dex's prefix makes that dex not read", async () => {
    const { fake, account } = wrappedRig(interceptState("abc", (venue) => Response.json(stateOf(venue, "xyz"))))
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] }).addDex({ name: "abc", markets: ["OIL"] })
    fake.mainnet.account(ME.lower).addPosition("xyz:GOLD", { size: "1.0" }).addPosition("BTC", { size: "1.0" })
    const result = await account()

    expect(result.dexs_not_read).toEqual([{ name: "abc", reason: UNEXPECTED_STATE }])
    expect(result.perps.map((perp) => perp.dex.name)).toEqual([null, "xyz"])
  })

  test("a position of size 0 makes the dex not read", async () => {
    const { fake, account } = wrappedRig(
      interceptState("abc", (venue) => {
        const state = stateOf(venue, "abc") as { assetPositions: { position: { szi: string } }[] }
        state.assetPositions[0]!.position.szi = "0.0"
        return Response.json(state)
      }),
    )
    fake.mainnet.addDex({ name: "abc", markets: ["OIL"] })
    fake.mainnet.account(ME.lower).addPosition("abc:OIL", { size: "1.0" })

    expect((await account()).dexs_not_read[0]?.name).toBe("abc")
  })

  test("the own dex's position with a dex prefix fails the call, since the own dex is needed", async () => {
    const { fake, call } = wrappedRig(interceptState(null, (venue) => Response.json(stateOf(venue, "xyz"))))
    fake.mainnet.addDex({ name: "xyz", markets: ["GOLD"] })
    fake.mainnet.account(ME.lower).addPosition("xyz:GOLD", { size: "1.0" })

    await expect(call()).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining("perp account state"),
    })
  })
})
