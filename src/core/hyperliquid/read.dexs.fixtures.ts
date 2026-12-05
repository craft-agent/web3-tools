import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { invoke } from "../tool"
import { defineHyperliquidRead } from "./read"
import type { DexsResult } from "./read.dexs.schema"
import { FakeVenue } from "./testing"

/** The EIP-55 test vectors: each address in the lower case the venue writes, and in the checksum form a result gives. */
export const ADDRESSES = {
  first: { lower: "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed", shown: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed" },
  second: { lower: "0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359", shown: "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359" },
  third: { lower: "0xdbf03b407c01e7cd3cbea99509d93f8dddc8c6fb", shown: "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB" },
} as const

/** USDC's `tokenId` in the fake, and a second token's. */
export const USDC_HEX_ID = "0x6d1e7cde53ba9467b783cb7c530ce054"
export const USDH_HEX_ID = "0x54c0d8e2c0e6b6e0a1e5c1b3a6b0a5f1"

/** What every read of the tool asks of the venue. */
export const DEXS_REQUEST_TYPES = ["allPerpMetas", "perpDexs", "spotMeta"]

const CTX = { cwd: process.cwd() }
const LETTERS = 26
const FIRST_LETTER = 97

/**
 * A fake venue with the `dexs` tool reading from it: `read` calls the method and returns its result. `fake` keeps
 * its defaults, the own dex with three markets and USDC as token 0.
 */
export function rig() {
  const fake = new FakeVenue()
  const tool = defineHyperliquidRead({ fetch: fake.fetch, env: {} })
  return {
    fake,
    tool,
    call: (args: Record<string, unknown>) => invoke(tool, { method: "dexs", network: "mainnet", ...args }, CTX),
    read: async (network: HyperliquidNetworkKey = "mainnet"): Promise<DexsResult> => {
      const { dexs } = await invoke(tool, { method: "dexs", network }, CTX)
      return dexs!
    },
  }
}

/**
 * Mainnet as the tests of `dexs` use it: tokens USDH (index 360, in the list's second place) and PURR (index 1, in
 * its third), and three builder dexs: `xyz` with USDH as collateral and a delisted market, `abc` with PURR and no
 * market, and `pqr` with USDC.
 */
export function populate(fake: FakeVenue): FakeVenue {
  fake.mainnet
    .addToken({ name: "USDH", index: 360, tokenId: USDH_HEX_ID })
    .addToken({ name: "PURR", index: 1 })
    .addDex({
      name: "xyz",
      fullName: "XYZ Markets",
      deployer: ADDRESSES.first.lower,
      oracleUpdater: ADDRESSES.second.lower,
      feeRecipient: ADDRESSES.third.lower,
      collateralToken: 360,
      markets: ["GOLD", { name: "SILVER", delisted: true }, "OIL"],
    })
    .addDex({ name: "abc", deployer: ADDRESSES.second.lower, collateralToken: 1 })
    .addDex({ name: "pqr", deployer: ADDRESSES.third.lower, markets: ["AAA"] })
  return fake
}

/** A name of two to four lower-case letters for the `index`th builder dex, so many dexs can be added. */
export function dexName(index: number): string {
  const letter = (value: number) => String.fromCharCode(FIRST_LETTER + (value % LETTERS))
  return `${letter(index)}${letter(Math.floor(index / LETTERS))}x`
}
