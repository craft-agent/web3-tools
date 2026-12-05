import type { z } from "zod"
import { FakeHyperEvm } from "../cctp/testing"
import { parseEvmAddress } from "../evm/address"
import type { ToolContext } from "../tool"
import { defineHyperliquidMove } from "./move"
import type { moveInput, moveOutput } from "./move.schema"
import { seedOrderVenue } from "./order.testing"
import {
  DEST,
  NEW_DEST,
  perpOf as perpBalanceOf,
  PURR,
  PURR_ID,
  spotOf as spotBalanceOf,
  USDC,
} from "./testing.exchange.apply.testing"
import { cleanVenueToolRigs, makeVenueToolRig, type VenueToolRig } from "./venue.rig"
import { OWNER } from "./write.fixtures"

/** The result of the tool. */
export type MoveResult = z.output<typeof moveOutput>

/** `web3_hyperliquid_move` wired to a fake venue and a fake HyperEVM, a fresh state directory and a clock a test moves. */
export type MoveRig = VenueToolRig<typeof moveInput, typeof moveOutput> & { evm: FakeHyperEvm }

/** Removes the state directories the rigs made. */
export const cleanMoveRigs = cleanVenueToolRigs

/** A Hyperliquid account the venue knows, which a send goes to; an address the venue has never seen; the token ids and names. */
export { DEST, NEW_DEST, PURR, PURR_ID, USDC }

/** An address on another chain, which no wallet of the rig owns. */
export const EVM_RECIPIENT = parseEvmAddress("0x90f79bf6eb2c4f870365e785982e1f101e9b3b5a")

/** The address of the wallet `savings`, the first account of a seed phrase: one of the person's own. */
export const SAVINGS = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94"

/**
 * The order rig's venue (it lists PURR as token 1, which pairs with USDC) with `main` holding 100 in its perp balance,
 * 50 USDC and 10 PURR in its spot balance, and the account DEST holding 5 in its perp balance, on both networks.
 */
export function makeMoveRig(options: ToolContext["options"] = undefined): MoveRig {
  const evm = new FakeHyperEvm()
  const rig = seedOrderVenue(
    makeVenueToolRig((deps) => defineHyperliquidMove({ ...deps, fetch: evm.route(deps.fetch ?? fetch) }), options),
  )
  for (const state of [rig.fake.mainnet, rig.fake.testnet]) {
    state
      .account(OWNER)
      .setPerpState(null, { withdrawable: "100.0", accountValue: "100.0", rawUsd: "100.0" })
      .addBalance("USDC", { total: "50.0" })
      .addBalance("PURR", { total: "10.0" })
    state.account(DEST).setPerpState(null, { withdrawable: "5.0" })
  }
  return Object.assign(rig, { evm })
}

/** The raw arguments of a withdrawal of 10 USDC to Base Sepolia on testnet by the wallet `main`, whose fee ceiling is above the fee a rig's HyperEVM gives. */
export function withdrawArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    network: "testnet",
    account: "main",
    kind: "withdraw",
    amount: "10",
    chain: "base-sepolia",
    to: EVM_RECIPIENT,
    max_fee: "200000",
    ...changes,
  }
}

/** The raw arguments of a send of 10 USDC to DEST on testnet by the wallet `main`. */
export function sendArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { network: "testnet", account: "main", kind: "send", amount: "10", to: DEST, ...changes }
}

/** The raw arguments of a transfer of 10 USDC to the spot balance on testnet by the wallet `main`. */
export function transferArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { network: "testnet", account: "main", kind: "transfer", amount: "10", to: "spot", ...changes }
}

/** What `address` has in its perp balance on testnet, as the venue writes it. */
export function perpOf(rig: Pick<MoveRig, "fake">, address: string = OWNER): string {
  return perpBalanceOf(rig.fake, address)
}

/** What `address` has free of the spot token with this index on testnet. */
export function spotOf(rig: Pick<MoveRig, "fake">, token: number, address: string = OWNER): string {
  return spotBalanceOf(rig.fake, address, token)
}

/** Moves the venue's clock and the fake's together, so what the fake books is dated as the tool's clock reads. */
export function advance(rig: Pick<MoveRig, "clock" | "fake">, ms: number): void {
  rig.clock.now += ms
  rig.fake.now += ms
}

/** Makes the next post reach the venue, which applies it, and then fail as a connection that dropped: the call gets no answer. */
export function lost(rig: Pick<MoveRig, "fake">): void {
  rig.fake.injectExchange("testnet", "lost", { once: true })
}

/** Makes the next post fail before the venue applies anything: the call gets no answer either. */
export function dropped(rig: Pick<MoveRig, "fake">): void {
  rig.fake.injectExchange("testnet", "dropped", { once: true })
}

/** The action the fake's exchange received at its `place`-th post. */
export function postedMove(rig: Pick<MoveRig, "posts">, place = 0): Record<string, unknown> {
  return (rig.posts()[place]?.body as { action: Record<string, unknown> }).action
}
