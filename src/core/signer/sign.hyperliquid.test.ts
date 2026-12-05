import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { inspect } from "node:util"
import { secp256k1 } from "@noble/curves/secp256k1.js"
import { prepareVenueAction } from "../hyperliquid/action.prepare"
import { recoverVenueSigner } from "../hyperliquid/signature"
import { exchangeBodyOf, signVenueAction, SignedVenueAction } from "./sign.hyperliquid"
import type { VenueActionRequest } from "./sign.hyperliquid"
import { ACCOUNT_0, ACCOUNT_1, L1_REQUEST, USER_REQUEST } from "./sign.hyperliquid.fixtures"
import { fakeRuntime, HARDHAT_KEY_0, HARDHAT_PHRASE, holdsKeyMaterial, makeStateDir, writeWallet } from "./testing"

let stateDir: string

beforeEach(() => {
  stateDir = makeStateDir()
})

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true })
})

const lone = (address = ACCOUNT_0) => ({ label: "main", index: null, address })

describe("signVenueAction: a lone EVM key", () => {
  const runtime = fakeRuntime({ WEB3_TOOLS_WALLET_MAIN: HARDHAT_KEY_0 })

  test("signs an L1 action: the body holds its wire, nonce, expiry and a signature of the sender", async () => {
    const signed = await signVenueAction(lone(), L1_REQUEST, runtime, stateDir)
    const prepared = prepareVenueAction(L1_REQUEST)
    const body = exchangeBodyOf(signed)

    expect(signed.from).toBe(ACCOUNT_0)
    expect(signed.hash).toBe(prepared.hash)
    expect(signed.hash).toMatch(/^0x[0-9a-f]{64}$/)
    expect(Object.keys(body)).toEqual(["action", "nonce", "signature", "vaultAddress", "expiresAfter"])
    expect(body.action).toEqual(prepared.action)
    expect(body.nonce).toBe(L1_REQUEST.nonce)
    expect(body.expiresAfter).toBe(L1_REQUEST.nonce + 60_000)
    expect(body.vaultAddress).toBeNull()
    expect(body.signature.r).toMatch(/^0x[0-9a-f]{64}$/)
    expect(body.signature.s).toMatch(/^0x[0-9a-f]{64}$/)
    expect([27, 28]).toContain(body.signature.v)
    expect(recoverVenueSigner(prepared.digest, body.signature)).toBe(ACCOUNT_0)
  })

  test("signs a user-signed action: no expiry, and the chain fields on its wire", async () => {
    const signed = await signVenueAction(lone(), USER_REQUEST, runtime, stateDir)
    const prepared = prepareVenueAction(USER_REQUEST)
    const body = exchangeBodyOf(signed)

    expect(signed.hash).toBe(prepared.hash)
    expect(body.expiresAfter).toBeNull()
    expect(body.vaultAddress).toBeNull()
    expect(body.nonce).toBe(USER_REQUEST.nonce)
    expect(body.action).toMatchObject({ type: "usdSend", signatureChainId: "0x66eee", hyperliquidChain: "Testnet" })
    expect(recoverVenueSigner(prepared.digest, body.signature)).toBe(ACCOUNT_0)
  })

  test("the signature has a low s", async () => {
    const half = secp256k1.Point.Fn.ORDER >> 1n
    for (let round = 0; round < 8; round++) {
      const { signature } = exchangeBodyOf(await signVenueAction(lone(), L1_REQUEST, runtime, stateDir))
      expect(BigInt(signature.s) <= half).toBe(true)
    }
  })

  test("takes the sender's address in any case", async () => {
    const signed = await signVenueAction(lone(ACCOUNT_0.toLowerCase()), L1_REQUEST, runtime, stateDir)
    expect(signed.from).toBe(ACCOUNT_0)
  })

  test("is hedged: two signatures of one request differ, with one hash", async () => {
    const first = await signVenueAction(lone(), L1_REQUEST, runtime, stateDir)
    const second = await signVenueAction(lone(), L1_REQUEST, runtime, stateDir)
    expect(first.hash).toBe(second.hash)
    expect(exchangeBodyOf(first).signature).not.toEqual(exchangeBodyOf(second).signature)
    const digest = prepareVenueAction(L1_REQUEST).digest
    for (const signed of [first, second]) {
      expect(recoverVenueSigner(digest, exchangeBodyOf(signed).signature)).toBe(ACCOUNT_0)
    }
  })

  test("takes index 0 of a lone key, and refuses another", async () => {
    expect((await signVenueAction({ ...lone(), index: 0 }, L1_REQUEST, runtime, stateDir)).from).toBe(ACCOUNT_0)
    await expect(signVenueAction({ ...lone(), index: 1 }, L1_REQUEST, runtime, stateDir)).rejects.toMatchObject({
      code: "invalid_argument",
    })
  })
})

describe("signVenueAction: a seed phrase", () => {
  const runtime = fakeRuntime({ WEB3_TOOLS_WALLET_MAIN: HARDHAT_PHRASE })
  const requests: [string, VenueActionRequest][] = [
    ["an L1 action", L1_REQUEST],
    ["a user-signed action", USER_REQUEST],
  ]

  test("signs account 0 when no index is given", async () => {
    expect((await signVenueAction(lone(), L1_REQUEST, runtime, stateDir)).from).toBe(ACCOUNT_0)
  })

  test.each(requests)("signs %s as account #1, 0x70997970…79C8", async (_name, request) => {
    const signed = await signVenueAction({ label: "main", index: 1, address: ACCOUNT_1 }, request, runtime, stateDir)
    expect(signed.from).toBe(ACCOUNT_1)
    expect(recoverVenueSigner(prepareVenueAction(request).digest, exchangeBodyOf(signed).signature)).toBe(ACCOUNT_1)
  })

  test("reads the wallet's file when no variable is set", async () => {
    writeWallet(stateDir, "filed", HARDHAT_PHRASE)
    const sender = { label: "filed", index: 1, address: ACCOUNT_1 }
    expect((await signVenueAction(sender, L1_REQUEST, fakeRuntime(), stateDir)).from).toBe(ACCOUNT_1)
  })
})

describe("a signed venue action hides its signature", () => {
  test("no string of it carries the signature, and only its hash and sender are listed", async () => {
    const runtime = fakeRuntime({ WEB3_TOOLS_WALLET_MAIN: HARDHAT_KEY_0 })
    const signed = await signVenueAction(lone(), L1_REQUEST, runtime, stateDir)
    const { r, s } = exchangeBodyOf(signed).signature
    const shown = [
      JSON.stringify(signed),
      String(signed),
      `${signed}`,
      inspect(signed),
      inspect({ signed }),
      String(signed.toJSON()),
    ]

    expect(JSON.parse(shown[0])).toEqual({ hash: signed.hash, from: ACCOUNT_0 })
    expect(shown[1]).toBe(signed.hash)
    expect(shown[3]).toBe(signed.hash)
    for (const text of shown) {
      for (const part of [r, s]) {
        expect(text).not.toContain(part.slice(2))
        expect(text).not.toContain(part.slice(2, 40))
      }
    }
    expect(holdsKeyMaterial(signed)).toBe(false)
    expect(Object.keys(signed)).toEqual(["hash", "from"])
    expect(Reflect.ownKeys(signed).every((key) => typeof key === "string")).toBe(true)
  })

  test("a signed action built from a body returns that body", () => {
    const body = {
      action: { type: "cancel" },
      nonce: 1,
      signature: { r: `0x${"1".repeat(64)}`, s: `0x${"2".repeat(64)}`, v: 27 as const },
      vaultAddress: null,
      expiresAfter: null,
    }
    const signed = new SignedVenueAction(body, `0x${"3".repeat(64)}`, ACCOUNT_0)
    expect(exchangeBodyOf(signed)).toBe(body)
    expect(signed.hash).toBe(`0x${"3".repeat(64)}`)
    expect(JSON.stringify(signed)).not.toContain("1111")
  })
})
