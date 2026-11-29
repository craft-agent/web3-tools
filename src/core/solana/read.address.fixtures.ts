import { invoke } from "../tool"
import { defineSolanaRead } from "./read"
import type { AddressResult } from "./read.address.schema"
import { CTX } from "./read.decode.fixtures"
import { testAddress } from "./testing"
import type { FakeParsed, FakeSolanaCluster } from "./testing.cluster"

export const WALLET = testAddress(1)
export const OTHER = testAddress(2)
export const MINT = testAddress(3)
export const TOKENS = testAddress(4)
export const AUTHORITY = testAddress(5)
export const DELEGATE = testAddress(6)
export const VOTER = testAddress(7)
export const PROGRAM = testAddress(8)

/** The `address` result of `of` on the fake cluster. */
export async function addressOf(cluster: FakeSolanaCluster, of: string): Promise<AddressResult> {
  const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })
  const { address: result } = await invoke(tool, { method: "address", chain: "solana", address: of }, CTX)
  if (result === undefined) throw new Error("the call returned no address")
  return result
}

/** Puts an account of `owner` at `at` that the node shows parsed. */
export function parsedAccount(
  cluster: FakeSolanaCluster,
  at: string,
  owner: string,
  space: number,
  parsed: FakeParsed,
) {
  cluster.setAccount(at, { owner, space, parsed })
}
