import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { rmSync } from "node:fs"
import { isToolError } from "../errors"
import type { ErrorCode } from "../errors"
import * as signature from "../hyperliquid/signature"
import * as derive from "./derive"
import { exchangeBodyOf, signVenueAction } from "./sign.hyperliquid"
import { ACCOUNT_0, ACCOUNT_1, L1_REQUEST, USER_REQUEST } from "./sign.hyperliquid.fixtures"
import {
  fakeRuntime,
  HARDHAT_KEY_0,
  HARDHAT_PHRASE,
  holdsKeyMaterial,
  makeStateDir,
  SOLANA_KEYPAIR_BASE58,
  writeWallet,
} from "./testing"

const KEY_RUNTIME = fakeRuntime({ WEB3_TOOLS_WALLET_MAIN: HARDHAT_KEY_0 })
const PHRASE_RUNTIME = fakeRuntime({ WEB3_TOOLS_WALLET_MAIN: HARDHAT_PHRASE })

let stateDir: string

beforeEach(() => {
  stateDir = makeStateDir()
})

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true })
})

async function failure(work: () => unknown): Promise<Error> {
  try {
    await work()
  } catch (error) {
    return error as Error
  }
  throw new Error("the call did not refuse")
}

async function expectRefusal(code: ErrorCode, work: () => unknown): Promise<Error> {
  const error = await failure(work)
  expect(isToolError(error) && error.code).toBe(code)
  expect(holdsKeyMaterial(error)).toBe(false)
  return error
}

describe("a key that no longer opens the address", () => {
  test("is stale, and signs nothing", async () => {
    const made = spyOn(signature, "venueSignatureOf")
    try {
      const error = await expectRefusal("stale", () =>
        signVenueAction({ label: "main", index: null, address: ACCOUNT_1 }, L1_REQUEST, KEY_RUNTIME, stateDir),
      )
      expect(error.message).toBe(`Wallet "main" no longer opens ${ACCOUNT_1}; nothing was signed.`)
      expect(made).not.toHaveBeenCalled()
    } finally {
      made.mockRestore()
    }
  })

  test("is stale for the wrong account of a seed phrase", async () => {
    await expectRefusal("stale", () =>
      signVenueAction({ label: "main", index: 2, address: ACCOUNT_1 }, USER_REQUEST, PHRASE_RUNTIME, stateDir),
    )
  })
})

describe("a key that cannot sign here", () => {
  test("a Solana keypair is invalid_argument, as for a transaction", async () => {
    const runtime = fakeRuntime({ WEB3_TOOLS_WALLET_MAIN: SOLANA_KEYPAIR_BASE58 })
    const error = await expectRefusal("invalid_argument", () =>
      signVenueAction({ label: "main", index: null, address: ACCOUNT_0 }, L1_REQUEST, runtime, stateDir),
    )
    expect(error.message).toBe('Wallet "main" holds a Solana key, which cannot act on EVM chains.')
  })

  test("an account other than #0 of a lone key is invalid_argument", async () => {
    const error = await expectRefusal("invalid_argument", () =>
      signVenueAction({ label: "main", index: 3, address: ACCOUNT_0 }, L1_REQUEST, KEY_RUNTIME, stateDir),
    )
    expect(error.message).toContain("no account #3")
  })

  test("a wallet that is not set up passes its refusal through", async () => {
    await expectRefusal("unauthenticated", () =>
      signVenueAction({ label: "absent", index: null, address: ACCOUNT_0 }, L1_REQUEST, fakeRuntime(), stateDir),
    )
    writeWallet(stateDir, "loose", HARDHAT_KEY_0, 0o644)
    await expectRefusal("forbidden", () =>
      signVenueAction({ label: "loose", index: null, address: ACCOUNT_0 }, L1_REQUEST, fakeRuntime(), stateDir),
    )
  })
})

describe("a request that cannot be signed", () => {
  test("is invalid_argument before any key is read", async () => {
    const sender = { label: "absent", index: null, address: ACCOUNT_0 }
    const bad = [
      { ...L1_REQUEST, expiresAfter: undefined },
      { ...L1_REQUEST, expiresAfter: L1_REQUEST.nonce },
      { ...USER_REQUEST, expiresAfter: L1_REQUEST.nonce + 60_000 },
      { ...L1_REQUEST, nonce: 0 },
      { ...L1_REQUEST, network: "mainnet2" },
      { ...L1_REQUEST, action: { type: "cancel", cancels: [] } },
      { ...USER_REQUEST, action: { type: "usdSend", destination: "0x1234", amount: "1" } },
      { ...USER_REQUEST, action: { type: "usdSend", destination: ACCOUNT_1, amount: "0" } },
      { ...USER_REQUEST, action: { type: "withdraw3" } },
    ] as unknown as Parameters<typeof signVenueAction>[1][]
    for (const request of bad) {
      await expectRefusal("invalid_argument", () => signVenueAction(sender, request, fakeRuntime(), stateDir))
    }
  })
})

describe("a failure while the key is held", () => {
  test("inside the signature's making is replaced by a fixed message with no cause", async () => {
    const made = spyOn(signature, "venueSignatureOf").mockImplementation(() => {
      throw new Error(`${HARDHAT_KEY_0} ${HARDHAT_PHRASE}`)
    })
    try {
      const error = await expectRefusal("internal_error", () =>
        signVenueAction({ label: "main", index: null, address: ACCOUNT_0 }, L1_REQUEST, KEY_RUNTIME, stateDir),
      )
      expect(error.message).toBe('The signer failed while signing for wallet "main".')
      expect(error.cause).toBeUndefined()
    } finally {
      made.mockRestore()
    }
  })

  test("in the derivation of a seed phrase's account is replaced the same way", async () => {
    const seed = spyOn(derive, "phraseSeed").mockImplementation(() => {
      throw new Error(HARDHAT_PHRASE)
    })
    try {
      const error = await expectRefusal("internal_error", () =>
        signVenueAction({ label: "main", index: 0, address: ACCOUNT_0 }, L1_REQUEST, PHRASE_RUNTIME, stateDir),
      )
      expect(error.message).toBe('The signer failed while signing for wallet "main".')
      expect(error.cause).toBeUndefined()
    } finally {
      seed.mockRestore()
    }
  })

  test("a signature that does not recover the address is an error, not a result", async () => {
    const recover = spyOn(signature, "recoverVenueSigner").mockImplementation(() => ACCOUNT_1)
    try {
      const error = await expectRefusal("internal_error", () =>
        signVenueAction({ label: "main", index: null, address: ACCOUNT_0 }, L1_REQUEST, KEY_RUNTIME, stateDir),
      )
      expect(error.message).toBe('The signature for wallet "main" does not recover its address.')
    } finally {
      recover.mockRestore()
    }
  })
})

describe("the secret", () => {
  test.each([
    ["a lone key", KEY_RUNTIME, null],
    ["a seed phrase's account", PHRASE_RUNTIME, 0],
  ])("of %s is zeroed after signing, and so after a failure", async (_name, runtime, index) => {
    const sender = { label: "main", index, address: ACCOUNT_0 }
    const original = derive.evmAddress
    let seen: Uint8Array | undefined
    let copy: Uint8Array | undefined
    const address = spyOn(derive, "evmAddress").mockImplementation((secret) => {
      seen = secret
      copy = new Uint8Array(secret)
      return original(secret)
    })
    try {
      const signed = await signVenueAction(sender, L1_REQUEST, runtime, stateDir)
      expect(exchangeBodyOf(signed).signature.r).toMatch(/^0x/)
      expect(copy?.some((byte) => byte !== 0)).toBe(true)
      expect(seen?.every((byte) => byte === 0)).toBe(true)

      const made = spyOn(signature, "venueSignatureOf").mockImplementation(() => {
        throw new Error("fails after reading the key")
      })
      try {
        await expectRefusal("internal_error", () => signVenueAction(sender, L1_REQUEST, runtime, stateDir))
      } finally {
        made.mockRestore()
      }
      expect(copy?.some((byte) => byte !== 0)).toBe(true)
      expect(seen?.every((byte) => byte === 0)).toBe(true)
    } finally {
      address.mockRestore()
    }
  })
})
