import { base58, base64 } from "@scure/base"
import { invoke } from "../tool"
import { defineSolanaRead } from "./read"
import type { DecodeResult } from "./read.decode.schema"
import type { FakeSolanaCluster } from "./testing.cluster"

/** The context a read runs in. */
export const CTX = { cwd: process.cwd() }

/** Runs `decode` against the fake cluster with `args` besides the method and `chain: "solana"`. */
export async function decode(cluster: FakeSolanaCluster, args: Record<string, unknown>): Promise<DecodeResult> {
  const tool = defineSolanaRead({ fetch: cluster.fetch, env: {} })
  const result = await invoke(tool, { method: "decode", chain: "solana", ...args }, CTX)
  if (result.decode === undefined) throw new Error("the call returned no decode")
  return result.decode
}

/** The same as base64, the form the cluster takes a transaction in. */
export function asBase64(bytes: Uint8Array): string {
  return base64.encode(bytes)
}

/** The same as base58, the form Solana tools show instruction data in. */
export function asBase58(bytes: Uint8Array): string {
  return base58.encode(bytes)
}
