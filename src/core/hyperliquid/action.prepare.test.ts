import { describe, expect, test } from "bun:test"
import { bytesToHex } from "@noble/curves/utils.js"
import { isToolError } from "../errors"
import { l1ActionHash, l1Digest, prepareVenueAction } from "./action.prepare"
import type { VenueActionRequest } from "./action"
import { ADDRESS, asset, cancel, NONCE, send } from "./action.fixtures"

const SDK_VAULT = "0x1719884eb866cb12b2287399b15f7db5e7d775ea"
const WIRE = { type: "dummy", num: 1 }

function code(work: () => unknown): string | false {
  try {
    work()
  } catch (error) {
    return isToolError(error) && error.code
  }
  return false
}

describe("l1ActionHash", () => {
  const hash = (vault: string | null, expiresAfter: number | null, nonce = NONCE) =>
    bytesToHex(l1ActionHash(WIRE, nonce, vault, expiresAfter))

  test("is 32 bytes, and each of the nonce, the vault and the expiry changes it", () => {
    expect(l1ActionHash(WIRE, NONCE, null, null)).toHaveLength(32)
    const hashes = [
      hash(null, null),
      hash(null, null, NONCE + 1),
      hash(SDK_VAULT, null),
      hash(null, NONCE + 60_000),
      hash(SDK_VAULT, NONCE + 60_000),
    ]
    expect(new Set(hashes).size).toBe(hashes.length)
  })

  test("takes a vault in any case, and a nonce of 0", () => {
    expect(hash(SDK_VAULT.toUpperCase().replace("0X", "0x"), null)).toBe(hash(SDK_VAULT, null))
    expect(code(() => hash(null, null, 0))).toBe(false)
  })

  test("refuses a nonce or expiry that is not a whole number, and a vault that is not an address", () => {
    for (const nonce of [-1, 1.5, 2 ** 53, Number.NaN])
      expect(code(() => hash(null, null, nonce))).toBe("internal_error")
    for (const expiry of [-1, 1.5, 2 ** 53]) expect(code(() => hash(null, expiry))).toBe("internal_error")
    for (const vault of ["", "0x1234", ADDRESS.slice(2)]) expect(code(() => hash(vault, null))).toBe("internal_error")
  })

  test("refuses a wire that cannot be packed", () => {
    expect(code(() => l1ActionHash({ type: "x", num: 1.5 }, NONCE, null, null))).toBe("internal_error")
  })
})

describe("l1Digest", () => {
  test("is 32 bytes, and mainnet and testnet sign different ones", () => {
    const hash = l1ActionHash(WIRE, NONCE, null, null)
    expect(l1Digest(hash, "mainnet")).toHaveLength(32)
    expect(bytesToHex(l1Digest(hash, "mainnet"))).not.toBe(bytesToHex(l1Digest(hash, "testnet")))
  })

  test("refuses a hash that is not 32 bytes", () => {
    expect(code(() => l1Digest(new Uint8Array(31), "mainnet"))).toBe("internal_error")
  })
})

describe("prepareVenueAction", () => {
  const prepare = (request: unknown) => prepareVenueAction(request as VenueActionRequest)

  test("an L1 action: its wire, nonce and expiry, and the digest it is known by", () => {
    const prepared = prepare(cancel())
    expect(prepared).toMatchObject({
      network: "mainnet",
      signed: "l1",
      action: { type: "cancel", cancels: [{ a: 4, o: 7 }] },
      nonce: NONCE,
      expiresAfter: NONCE + 60_000,
    })
    expect(prepared.digest).toHaveLength(32)
    expect(prepared.hash).toBe(`0x${bytesToHex(prepared.digest)}`)
    const actionHash = l1ActionHash(prepared.action, NONCE, null, NONCE + 60_000)
    expect(bytesToHex(prepared.digest)).toBe(bytesToHex(l1Digest(actionHash, "mainnet")))
  })

  test("a user-signed action: no expiry, its wire with the chain fields, and its own digest", () => {
    const prepared = prepare(send())
    expect(prepared).toMatchObject({ network: "testnet", signed: "user", nonce: NONCE, expiresAfter: null })
    expect(prepared.action).toMatchObject({ type: "usdSend", time: NONCE, hyperliquidChain: "Testnet" })
    expect(prepared.hash).toBe(`0x${bytesToHex(prepared.digest)}`)
  })

  test("the same request gives the same hash, and another nonce or network another", () => {
    const hashes = [
      prepare(asset()).hash,
      prepare(asset()).hash,
      prepare({ ...(asset() as object), nonce: NONCE + 1 }).hash,
      prepare({ ...(asset() as object), network: "mainnet" }).hash,
    ]
    expect(hashes[0]).toBe(hashes[1])
    expect(new Set(hashes).size).toBe(3)
  })

  test("the wire is JSON-safe: it comes back from JSON unchanged, keys in order", () => {
    for (const request of [cancel(), send(), asset()]) {
      const { action } = prepare(request)
      expect(JSON.stringify(JSON.parse(JSON.stringify(action)))).toBe(JSON.stringify(action))
    }
  })
})
