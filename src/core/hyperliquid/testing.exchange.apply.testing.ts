import { rmSync } from "node:fs"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { exchangeBodyOf, signVenueAction } from "../signer/sign.hyperliquid"
import type { UserAction } from "./action"
import { formatExact } from "./decimal"
import { FakeVenue } from "./testing"
import { OWNER, postTo, SENDER, walletOf } from "./write.fixtures"

/** The id of the spot token PURR (index 1). */
export const PURR_ID = "0x00000000000000000000000000000002"

/** USDC's and PURR's `NAME:id`, as the venue writes a token in a send. */
export const USDC = "USDC:0x6d1e7cde53ba9467b783cb7c530ce054"
export const PURR = `PURR:${PURR_ID}`

/** A known account of the venue, one it has never seen, and an address on another chain. */
export const DEST = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
export const NEW_DEST = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"
export const EVM_RECIPIENT = "0x90f79bf6eb2c4f870365e785982e1f101e9b3b5a"

/** What the venue answers to an action it takes whole. */
export const DONE = { status: "ok", response: { type: "default" } }

/** What the venue answers to an action it refuses, with its sentence. */
export const err = (response: string) => ({ status: "err", response })

const wallets = new Map<FakeVenue, ReturnType<typeof walletOf>>()

/** Removes the state directories of the wallets the venues signed with. */
export function cleanApplyVenues(): void {
  for (const wallet of wallets.values()) rmSync(wallet.stateDir, { recursive: true, force: true })
  wallets.clear()
}

/** A venue where `main` holds 100 in its perp balance, 50 USDC and 10 PURR in its spot balance, and DEST is known with 5 perp. */
export function venue(): FakeVenue {
  const fake = new FakeVenue()
  fake.testnet.addToken({ name: "PURR", index: 1 })
  fake.testnet
    .account(OWNER)
    .setPerpState(null, { withdrawable: "100.0", accountValue: "100.0", rawUsd: "100.0" })
    .addBalance("USDC", { total: "50.0" })
    .addBalance("PURR", { total: "10.0" })
  fake.testnet.account(DEST).setPerpState(null, { withdrawable: "5.0" })
  return fake
}

/** Signs `action` as `main` and posts it to `network` with `nonce` (a step above the clock by default); the answer's JSON. */
export async function post(
  fake: FakeVenue,
  action: UserAction,
  nonce = fake.now++,
  network: HyperliquidNetworkKey = "testnet",
): Promise<unknown> {
  const wallet = wallets.get(fake) ?? walletOf()
  wallets.set(fake, wallet)
  const signed = await signVenueAction(SENDER, { network, nonce, action }, wallet.runtime, wallet.stateDir)
  return (await postTo(fake, network, exchangeBodyOf(signed))).json()
}

/** What `address` has in its perp balance on testnet, as the venue writes it. */
export const perpOf = (fake: FakeVenue, address: string) =>
  (fake.testnet.account(address).perpAnswer(null, fake.now) as { withdrawable: string }).withdrawable

/** What `address` has free of the spot token with this index on testnet. */
export const spotOf = (fake: FakeVenue, address: string, token: number) =>
  formatExact(fake.testnet.account(address).spotFree(token))

/** The ledger updates the venue gives for `address` on testnet, oldest first. */
export const updates = (fake: FakeVenue, address: string) =>
  fake.testnet.account(address).ledgerAnswer(0, Number.MAX_SAFE_INTEGER)

/** The oldest ledger update of `address`. */
export const deltaOf = (fake: FakeVenue, address: string) =>
  updates(fake, address)[0] as { time: number; delta: unknown }
