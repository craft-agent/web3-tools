import { utf8ToBytes } from "@noble/hashes/utils.js"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { findProgramAddress } from "./address"
import { setupHoldings } from "./read.holdings.fixtures"
import type { Finding, RiskResult } from "./read.risk.schema"
import { testAddress } from "./testing"
import type { FakeExtension, FakeSolanaCluster, MintInit } from "./testing.cluster"

/** The mint the risk tests are about, and the keys that hold its powers (each on the curve). */
export const MINT = testAddress(40)
export const MINT_KEY = testAddress(41)
export const FREEZE_KEY = testAddress(42)
export const OTHER_KEY = testAddress(43)

/** A program that is not a loader or a token program, and an address derived by it, which no key can sign for. */
export const OTHER_PROGRAM = testAddress(60)
export const DERIVED = findProgramAddress([utf8ToBytes("pool")], OTHER_PROGRAM).address

export const TOKEN_2022 = SOLANA_PROGRAMS.token2022Program

/** The cluster, CoinGecko and Jupiter behind one `fetch`, and `risk`: the result of the method for `token` on `chain`. */
export function setupRisk() {
  const rig = setupHoldings()
  return {
    ...rig,
    risk: async (token: string = MINT, chain = "solana"): Promise<RiskResult> =>
      (await rig.call({ method: "risk", chain, token })).risk as RiskResult,
  }
}

/** Puts the mint of the tests at `MINT` under Token-2022 with `extensions`; `init` sets the rest. */
export function addToken2022(cluster: FakeSolanaCluster, extensions: FakeExtension[], init: MintInit = {}): void {
  cluster.addMint(MINT, { program: TOKEN_2022, decimals: 6, supply: 1_000n, ...init, extensions })
}

/** The findings of `result` in `area`. */
export function inArea(result: RiskResult, area: Finding["area"]): Finding[] {
  return result.findings.filter((finding) => finding.area === area)
}

/** The config object, the last parameter, of a request. */
export function configOf(params: unknown): Record<string, unknown> {
  return (params as unknown[]).at(-1) as Record<string, unknown>
}
