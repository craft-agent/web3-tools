import { hyperliquidNetwork, type HyperliquidNetworkKey } from "../chains/hyperliquid"
import { invoke } from "../tool"
import { defineHyperliquidRead } from "./read"
import type { BookResult } from "./read.book.schema"
import type { CandlesResult } from "./read.candles.schema"
import type { FundingResult } from "./read.funding.schema"
import type { MarketsResult } from "./read.markets.schema"
import type { SpotsResult } from "./read.spots.schema"
import { FakeVenue, type FakeFigures, type FakeMarketInput } from "./testing"
import { Venue } from "./venue"

const CTX = { cwd: process.cwd() }

/** The lower-case address a token's EVM contract has in the fake, and the EIP-55 form a result gives. */
export const HYPE_CONTRACT = {
  lower: "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed",
  shown: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
} as const

/** Tokens' ids in the fake's spot listing. */
export const TOKEN_IDS = {
  hype: "0x0d01dc5b2a6b4a2f9e3f7a6a1b2c3d4e",
  purr: "0x1a2b3c4d5e6f708192a3b4c5d6e7f801",
  usdh: "0x2b3c4d5e6f708192a3b4c5d6e7f80112",
} as const

/**
 * A fake venue with the read tool on it, both running on the fake's clock (`fake.now`): `call` runs a method as the
 * tool does (on mainnet unless told), `markets`, `spots`, `book`, `candles` and `funding` return the method's result,
 * and `venue` is a client of one network for the parts a tool does not reach.
 */
export function readRig() {
  const fake = new FakeVenue()
  const tool = defineHyperliquidRead({ fetch: fake.fetch, env: {}, now: () => fake.now })
  const call = (method: string, args: Record<string, unknown> = {}) =>
    invoke(tool, { method, network: "mainnet", ...args }, CTX)
  return {
    fake,
    tool,
    call,
    venue: (network: HyperliquidNetworkKey = "mainnet") =>
      new Venue(hyperliquidNetwork(network), { fetch: fake.fetch, env: {}, now: () => fake.now }),
    markets: async (args: Record<string, unknown> = {}): Promise<MarketsResult> =>
      (await call("markets", args)).markets!,
    spots: async (args: Record<string, unknown> = {}): Promise<SpotsResult> => (await call("spots", args)).spots!,
    book: async (args: Record<string, unknown> = {}): Promise<BookResult> => (await call("book", args)).book!,
    candles: async (args: Record<string, unknown> = {}): Promise<CandlesResult> =>
      (await call("candles", args)).candles!,
    funding: async (args: Record<string, unknown> = {}): Promise<FundingResult> =>
      (await call("funding", args)).funding!,
  }
}

/** Makes the venue's own dex list the coins named by `figures`' keys, in that order, each with its figures over the defaults. */
export function ownMarkets(fake: FakeVenue, figures: Record<string, Partial<FakeFigures>>): void {
  const markets: FakeMarketInput[] = Object.entries(figures).map(([name, set]) => ({ name, figures: set }))
  fake.mainnet.setOwnMarkets(markets)
}

/** Mainnet's spot listing as the tests of `spots` use it; the tokens' indexes and the pairs' are not their places. */
export function populateSpot(fake: FakeVenue): FakeVenue {
  fake.mainnet
    .addToken({
      name: "HYPE",
      index: 150,
      szDecimals: 2,
      weiDecimals: 18,
      tokenId: TOKEN_IDS.hype,
      fullName: "Hyperliquid",
      evmContract: { address: HYPE_CONTRACT.lower, evm_extra_wei_decimals: 0 },
    })
    .addToken({ name: "PURR", index: 1, tokenId: TOKEN_IDS.purr, isCanonical: true, fullName: "Purr" })
    .addToken({ name: "USDH", index: 360, szDecimals: 6, tokenId: TOKEN_IDS.usdh })
  fake.mainnet
    .addPair({ base: "PURR", quote: "USDC", index: 0, name: "PURR/USDC", isCanonical: true })
    .addPair({ base: "HYPE", quote: "USDC", index: 107, ctx: { dayNtlVlm: "9000000", markPx: "30", prevDayPx: "32" } })
    .addPair({ base: "HYPE", quote: "USDH", index: 230, ctx: { dayNtlVlm: "700000", markPx: "30.1", prevDayPx: "30" } })
    .addPair({ base: "PURR", quote: "USDH", index: 5, noCtx: true })
  return fake
}
