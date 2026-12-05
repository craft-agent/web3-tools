import { describe, expect, test } from "bun:test"
import { bytesToHex } from "@noble/curves/utils.js"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { l1ActionWire } from "./action"
import type { WireAction } from "./action"
import { l1ActionHash, l1Digest, prepareVenueAction } from "./action.prepare"
import { recoverVenueSigner } from "./signature"
import { L1_VECTORS, PUBLISHED_L1_VECTORS, SDK_SIGNER, SDK_VAULT } from "./sign.vectors"
import { L1_ACTIONS, PUBLISHED_ACTIONS, SDK_DUMMY_WIRE, vectorRows, vectorSignature } from "./sign.vectors.fixtures"

const NETWORKS: Record<string, HyperliquidNetworkKey> = { a: "mainnet", b: "testnet" }

/** The wire of a published action: the SDK's dummy is no kind of ours. */
function publishedWire(name: string): WireAction {
  return name === "sdk_dummy" ? SDK_DUMMY_WIRE : l1ActionWire(PUBLISHED_ACTIONS[name])
}

describe("the SDK's published L1 vectors", () => {
  for (const [name, source, nonce, expiry, vault, hash, r, s, v] of vectorRows(PUBLISHED_L1_VECTORS)) {
    test(`${name} on ${NETWORKS[source]}`, () => {
      expect(expiry).toBe("-")
      expect(vault === "-" || vault === SDK_VAULT).toBe(true)

      const actionHash = l1ActionHash(publishedWire(name), Number(nonce), vault === "-" ? null : vault, null)
      expect(`0x${bytesToHex(actionHash)}`).toBe(hash)
      const digest = l1Digest(actionHash, NETWORKS[source])
      expect(recoverVenueSigner(digest, vectorSignature(r, s, v))).toBe(SDK_SIGNER)
    })
  }

  test("every published action is covered: the dummy twice more with a vault, and the phantom's one on mainnet", () => {
    const names = new Set(vectorRows(PUBLISHED_L1_VECTORS).map(([name]) => name))
    expect([...names].sort()).toEqual(["sdk_dummy", ...Object.keys(PUBLISHED_ACTIONS)].sort())
    expect(vectorRows(PUBLISHED_L1_VECTORS)).toHaveLength(11)
  })
})

describe("the vectors made with the SDK's functions", () => {
  for (const [name, source, nonce, expiry, vault, hash, r, s, v] of vectorRows(L1_VECTORS)) {
    test(`${name} on ${NETWORKS[source]}${expiry === "-" ? " with no expiry" : ""}`, () => {
      expect(vault).toBe("-")
      const network = NETWORKS[source]
      const action = L1_ACTIONS[name]
      const signature = vectorSignature(r, s, v)

      if (expiry === "-") {
        const actionHash = l1ActionHash(l1ActionWire(action), Number(nonce), null, null)
        expect(`0x${bytesToHex(actionHash)}`).toBe(hash)
        expect(recoverVenueSigner(l1Digest(actionHash, network), signature)).toBe(SDK_SIGNER)
        return
      }

      const prepared = prepareVenueAction({ network, nonce: Number(nonce), expiresAfter: Number(expiry), action })
      expect(prepared.signed).toBe("l1")
      expect(prepared.expiresAfter).toBe(Number(expiry))
      expect(`0x${bytesToHex(l1ActionHash(prepared.action, Number(nonce), null, Number(expiry)))}`).toBe(hash)
      expect(recoverVenueSigner(prepared.digest, signature)).toBe(SDK_SIGNER)
      expect(prepared.hash).toBe(`0x${bytesToHex(prepared.digest)}`)
    })
  }

  test("every action of the table is covered on both networks, and `order` once more with no expiry", () => {
    const names = new Set(vectorRows(L1_VECTORS).map(([name]) => name))
    expect([...names].sort()).toEqual(Object.keys(L1_ACTIONS).sort())
    expect(vectorRows(L1_VECTORS)).toHaveLength(2 * names.size + 2)
  })
})
