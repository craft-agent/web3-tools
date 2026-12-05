import { describe, expect, test } from "bun:test"
import { ToolError } from "../errors"
import { marketPath } from "./market.path"
import type { ResolvedMarket } from "./resolve"

const perp = (coin: string, dex: string | null): ResolvedMarket =>
  ({
    kind: "perp",
    coin,
    asset: 1,
    delisted: false,
    dex: { index: dex === null ? 0 : 1, name: dex },
  }) as ResolvedMarket

const spot = (index: number): ResolvedMarket => ({ kind: "spot", coin: `@${index}`, pair: { index } }) as ResolvedMarket

function refusal(market: ResolvedMarket): unknown {
  try {
    return marketPath("mainnet", market)
  } catch (caught) {
    return caught
  }
}

describe("the path of a market", () => {
  test("a perp of the own dex is <network>/perp/<coin>, in the case the venue writes", () => {
    expect(marketPath("mainnet", perp("kPEPE", null))).toBe("mainnet/perp/kPEPE")
    expect(marketPath("testnet", perp("BTC", null))).toBe("testnet/perp/BTC")
  })

  test("a perp of a builder dex is <network>/dex/<dex>/<coin without its prefix>, stripping only the dex's own", () => {
    expect(marketPath("mainnet", perp("xyz:GOLD", "xyz"))).toBe("mainnet/dex/xyz/GOLD")
    expect(marketPath("mainnet", perp("xyz:xyz:GOLD", "xyz"))).toBe("mainnet/dex/xyz/xyz:GOLD")
  })

  test("a spot pair is <network>/spot/@<pair index>, by its index and never its ticker", () => {
    expect(marketPath("testnet", spot(107))).toBe("testnet/spot/@107")
  })

  test("a name that holds the separator is refused, since a grant could not tell it from two parts", () => {
    for (const market of [perp("a/b:GOLD", "a/b"), perp("xyz:GO/LD", "xyz")]) {
      expect(refusal(market)).toBeInstanceOf(ToolError)
      expect(refusal(market)).toMatchObject({ code: "invalid_argument" })
    }
  })
})
