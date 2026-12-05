import { describe, expect, test } from "bun:test"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { prepareVenueAction } from "./action.prepare"
import { recoverVenueSigner } from "./signature"
import { SDK_SIGNER, USER_VECTORS, VECTOR_NONCE } from "./sign.vectors"
import { USER_CASES, vectorRows, vectorSignature } from "./sign.vectors.fixtures"

const NETWORKS: Record<string, HyperliquidNetworkKey> = { Mainnet: "mainnet", Testnet: "testnet" }

describe("the user-signed vectors", () => {
  for (const [name, chain, r, s, v] of vectorRows(USER_VECTORS)) {
    test(`${name} on ${chain}`, () => {
      const { action, wire } = USER_CASES[name]
      const prepared = prepareVenueAction({ network: NETWORKS[chain], nonce: VECTOR_NONCE, action })

      expect(prepared.signed).toBe("user")
      expect(prepared.nonce).toBe(VECTOR_NONCE)
      expect(prepared.expiresAfter).toBeNull()
      expect(prepared.hash).toMatch(/^0x[0-9a-f]{64}$/)
      expect(recoverVenueSigner(prepared.digest, vectorSignature(r, s, v))).toBe(SDK_SIGNER)

      const expected = { ...wire, signatureChainId: "0x66eee", hyperliquidChain: chain }
      expect(JSON.stringify(prepared.action)).toBe(JSON.stringify(expected))
      expect(Object.keys(prepared.action)).toEqual(Object.keys(expected))
    })
  }

  test("every action of the table is covered on both networks", () => {
    const names = new Set(vectorRows(USER_VECTORS).map(([name]) => name))
    expect([...names].sort()).toEqual(Object.keys(USER_CASES).sort())
    expect(vectorRows(USER_VECTORS)).toHaveLength(2 * names.size)
  })
})
